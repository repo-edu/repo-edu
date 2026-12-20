import { Button, EmptyState, Text } from "@repo-edu/ui"
import {
  Eye,
  EyeOff,
  FileCode,
  Loader2,
  Palette,
} from "@repo-edu/ui/components/icons"
import { useMemo } from "react"
import {
  useAnalysisAuthorView,
  useAnalysisBlameResult,
  useAnalysisBlameStatus,
  useAnalysisResult,
  useAnalysisSelection,
} from "../../../analysis/analysis-contexts.js"
import { selectEffectiveBlameVisibleAuthors } from "../../../analysis/analysis-view-models.js"
import { selectSyntaxTheme } from "../../../session/selectors.js"
import { useSessionControllerSelector } from "../../../session/session-controller-context.js"
import {
  selectBlameVisibleAuthorsForScope,
  useAnalysisStore,
} from "../../../stores/analysis-store.js"
import { buildBlameDisplaySource } from "../../../utils/blame-highlighter.js"
import {
  AuthorSummary,
  computeAuthorContributions,
} from "./BlameAuthorSummary.js"
import { BlameGrid } from "./BlameGrid.js"
import { buildBlameCommitNumberMap } from "./blame-commit-numbering.js"
import { processBlameLines } from "./process-blame-lines.js"
import { useBlameCommentClassification } from "./use-blame-comment-classification.js"
import { useBlameHighlightedLines } from "./use-blame-highlighted-lines.js"

function PersonDbDeltaDisplay() {
  const { blameResult } = useAnalysisBlameResult()
  const delta = blameResult?.delta
  if (!delta) return null

  const hasChanges =
    delta.newPersons.length > 0 ||
    delta.newAliases.length > 0 ||
    delta.relinkedIdentities.length > 0

  if (!hasChanges) return null

  return (
    <div className="border-t px-3 py-2 space-y-0.5">
      <Text className="text-xs font-medium">PersonDB changes</Text>
      {delta.newPersons.length > 0 && (
        <Text className="text-xs text-muted-foreground">
          {delta.newPersons.length} new person
          {delta.newPersons.length !== 1 ? "s" : ""} discovered
        </Text>
      )}
      {delta.newAliases.length > 0 && (
        <Text className="text-xs text-muted-foreground">
          {delta.newAliases.length} new alias
          {delta.newAliases.length !== 1 ? "es" : ""} linked
        </Text>
      )}
      {delta.relinkedIdentities.length > 0 && (
        <Text className="text-xs text-muted-foreground">
          {delta.relinkedIdentities.length} identit
          {delta.relinkedIdentities.length !== 1 ? "ies" : "y"} relinked
        </Text>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function BlameTab({ filePath }: { filePath: string }) {
  const { result } = useAnalysisResult()
  const { blameResult } = useAnalysisBlameResult()
  const { blameStatus, blameErrorMessage } = useAnalysisBlameStatus()
  const { authorColorsByPersonId: colorMap } = useAnalysisAuthorView()
  const { analysisScopeKey } = useAnalysisSelection()

  const showMetadata = useAnalysisStore((s) => s.blameShowMetadata)
  const colorize = useAnalysisStore((s) => s.blameColorize)
  const syntaxColorize = useAnalysisStore((s) => s.blameSyntaxColorize)
  const hideEmpty = useAnalysisStore((s) => s.blameHideEmpty)
  const hideComments = useAnalysisStore((s) => s.blameHideComments)
  const visibleAuthors = useAnalysisStore((s) =>
    selectBlameVisibleAuthorsForScope(s, analysisScopeKey),
  )
  const toggleAuthor = useAnalysisStore((s) => s.toggleBlameAuthorVisible)

  const setBlameShowMetadata = useAnalysisStore((s) => s.setBlameShowMetadata)
  const setBlameColorize = useAnalysisStore((s) => s.setBlameColorize)
  const setBlameSyntaxColorize = useAnalysisStore(
    (s) => s.setBlameSyntaxColorize,
  )
  const setBlameHideEmpty = useAnalysisStore((s) => s.setBlameHideEmpty)
  const setBlameHideComments = useAnalysisStore((s) => s.setBlameHideComments)

  const syntaxTheme = useSessionControllerSelector(selectSyntaxTheme)
  const { fileBlame, source } = useMemo(() => {
    const fileBlame = blameResult?.fileBlames.find(
      (candidate) => candidate.path === filePath,
    )
    return {
      fileBlame,
      source: fileBlame ? buildBlameDisplaySource(fileBlame) : null,
    }
  }, [blameResult, filePath])
  const highlightedTokens = useBlameHighlightedLines(
    source,
    syntaxColorize,
    syntaxTheme,
  )
  const commentClassification = useBlameCommentClassification(source)

  const personDb = blameResult?.personDbOverlay ?? result?.personDbBaseline
  const commitNumberMap = useMemo(() => {
    return buildBlameCommitNumberMap(blameResult?.fileBlames ?? [])
  }, [blameResult])

  const processed = useMemo(() => {
    if (!fileBlame || !personDb) return []
    return processBlameLines(
      fileBlame,
      personDb,
      commitNumberMap,
      commentClassification,
    )
  }, [fileBlame, personDb, commitNumberMap, commentClassification])

  const lineFilteredLines = useMemo(() => {
    let lines = processed

    if (hideEmpty) {
      lines = lines.filter((p) => !p.isEmpty)
    }
    if (hideComments) {
      lines = lines.filter((p) => !p.isComment)
    }

    if (lines === processed) return lines

    return lines.map((p, i) => ({
      ...p,
      isFirstInGroup: i === 0 || lines[i - 1].line.sha !== p.line.sha,
    }))
  }, [processed, hideEmpty, hideComments])

  const contributions = useMemo(() => {
    if (!personDb) return []
    return computeAuthorContributions(lineFilteredLines, personDb)
  }, [lineFilteredLines, personDb])

  const effectiveVisibleAuthors = useMemo(
    () =>
      selectEffectiveBlameVisibleAuthors({
        storedVisibleAuthors: visibleAuthors,
        visibleAuthorIds: contributions.map((c) => c.personId),
      }),
    [visibleAuthors, contributions],
  )

  const filteredLines = useMemo(() => {
    if (effectiveVisibleAuthors === null) return lineFilteredLines
    const lines = lineFilteredLines.filter((p) =>
      effectiveVisibleAuthors.has(p.personId),
    )
    return lines.map((p, i) => ({
      ...p,
      isFirstInGroup: i === 0 || lines[i - 1].line.sha !== p.line.sha,
    }))
  }, [lineFilteredLines, effectiveVisibleAuthors])

  if (blameStatus === "running" && !fileBlame) {
    return (
      <div className="flex h-full items-center justify-center gap-2">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
        <Text className="text-sm text-muted-foreground">
          Loading blame data...
        </Text>
      </div>
    )
  }

  if (blameStatus === "error") {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <EmptyState message={blameErrorMessage ?? "Failed to load blame."} />
      </div>
    )
  }

  if (!blameResult || processed.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <EmptyState
          message={
            blameResult === null
              ? "No line authorship for the current settings. Press Analyse selected repository in the sidebar."
              : "No blame data for this file."
          }
        />
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar */}
      <div className="flex items-center gap-1 border-b px-3 py-1.5">
        <Button
          variant="toggle"
          size="sm"
          className="h-7 gap-1 text-xs"
          aria-pressed={showMetadata}
          onClick={() => setBlameShowMetadata(!showMetadata)}
        >
          {showMetadata ? (
            <Eye className="size-3.5" />
          ) : (
            <EyeOff className="size-3.5" />
          )}
          Metadata
        </Button>
        <Button
          variant="toggle"
          size="sm"
          className="h-7 gap-1 text-xs"
          aria-pressed={colorize}
          onClick={() => setBlameColorize(!colorize)}
        >
          <Palette className="size-3.5" />
          Colorize
        </Button>
        <Button
          variant="toggle"
          size="sm"
          className="h-7 gap-1 text-xs"
          aria-pressed={syntaxColorize}
          onClick={() => setBlameSyntaxColorize(!syntaxColorize)}
        >
          <FileCode className="size-3.5" />
          Syntax
        </Button>
        <Button
          variant="toggle"
          size="sm"
          className="h-7 gap-1 text-xs"
          aria-pressed={hideEmpty}
          onClick={() => setBlameHideEmpty(!hideEmpty)}
        >
          Hide Empty
        </Button>
        <Button
          variant="toggle"
          size="sm"
          className="h-7 gap-1 text-xs"
          aria-pressed={hideComments}
          onClick={() => setBlameHideComments(!hideComments)}
        >
          Hide Comments
        </Button>
      </div>

      {/* Scroll region: author summary scrolls away, grid header stays sticky */}
      <div className="overflow-auto flex-1 min-h-0">
        {colorize && contributions.length > 0 && (
          <AuthorSummary
            contributions={contributions}
            colorMap={colorMap}
            visibleAuthors={effectiveVisibleAuthors}
            onToggle={(personId) => {
              if (analysisScopeKey === null) return
              toggleAuthor({
                scopeKey: analysisScopeKey,
                personId,
                fileAuthorIds: contributions.map((c) => c.personId),
                resultAuthorIds: blameResult.authorSummaries.map(
                  (a) => a.personId,
                ),
              })
            }}
          />
        )}

        <BlameGrid
          processed={filteredLines}
          colorMap={colorMap}
          showMetadata={showMetadata}
          colorize={colorize}
          tokens={highlightedTokens}
        />
      </div>

      {/* PersonDB delta */}
      <PersonDbDeltaDisplay />
    </div>
  )
}
