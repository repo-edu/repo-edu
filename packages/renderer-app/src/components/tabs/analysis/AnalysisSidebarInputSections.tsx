import type { AnalysisInputs } from "@repo-edu/domain/types"
import { Checkbox, Input, Label, Text } from "@repo-edu/ui"
import { useCallback, useMemo, useState } from "react"
import { useAnalysisContext } from "../../../hooks/use-analysis-context.js"
import { selectAnalysisSidebarBlameConfig } from "../../../session/selectors.js"
import {
  useSessionController,
  useSessionControllerSelector,
} from "../../../session/session-controller-context.js"
import { ExtensionTagInput } from "../../settings/ExtensionTagInput.js"
import { CollapsibleSection } from "./AnalysisSidebarSection.js"

const COPY_MOVE_LABELS: Record<number, string> = {
  0: "None",
  1: "Within file (-M)",
  2: "Across files (-C)",
  3: "Across commits (-C -C)",
  4: "All commits (-C -C -C)",
}

/** The message of the last refused edit, kept beside the field it refused. */
export type AnalysisInputIssues = Partial<Record<keyof AnalysisInputs, string>>

type SidebarInputControls = {
  config: AnalysisInputs
  configInputResetKey: string
  updateAnalysisInputs: (patch: Partial<AnalysisInputs>) => void
  inputIssues: AnalysisInputIssues
}

function blurOnEnter(event: React.KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") event.currentTarget.blur()
}

function FieldIssue({ message }: { message: string | undefined }) {
  if (message === undefined) return null
  return <Text className="text-xs text-destructive">{message}</Text>
}

export function AnalysisSidebarInputSections({
  updateAnalysisInputs,
  inputIssues,
}: {
  updateAnalysisInputs: (patch: Partial<AnalysisInputs>) => void
  inputIssues: AnalysisInputIssues
}) {
  const config = useAnalysisContext().analysisInputs
  const blameSkip = config.blameSkip ?? false

  const configInputResetKey = useMemo(
    () =>
      JSON.stringify({
        subfolder: config.subfolder ?? "",
        includeFiles: config.includeFiles ?? [],
        since: config.since ?? "",
        until: config.until ?? "",
        excludeFiles: config.excludeFiles ?? [],
        excludeAuthors: config.excludeAuthors ?? [],
        excludeEmails: config.excludeEmails ?? [],
        excludeRevisions: config.excludeRevisions ?? [],
        excludeMessages: config.excludeMessages ?? [],
      }),
    [config],
  )

  return (
    <>
      <FileSelectionSection
        config={config}
        configInputResetKey={configInputResetKey}
        updateAnalysisInputs={updateAnalysisInputs}
        inputIssues={inputIssues}
      />
      <DateRangeSection
        config={config}
        configInputResetKey={configInputResetKey}
        updateAnalysisInputs={updateAnalysisInputs}
        inputIssues={inputIssues}
      />
      <BlameSection
        blameSkip={blameSkip}
        updateAnalysisInputs={updateAnalysisInputs}
      />
      <CollapsibleSection title="Options" sectionKey="options" showSeparator>
        <div className="flex items-center gap-2">
          <Checkbox
            id="whitespace"
            checked={config.whitespace ?? false}
            onCheckedChange={(checked) =>
              updateAnalysisInputs({ whitespace: checked === true })
            }
          />
          <Label htmlFor="whitespace" className="text-xs">
            Include whitespace changes
          </Label>
        </div>
      </CollapsibleSection>
      <ExclusionsSection
        config={config}
        configInputResetKey={configInputResetKey}
        updateAnalysisInputs={updateAnalysisInputs}
        inputIssues={inputIssues}
      />
    </>
  )
}

function BlameSection({
  blameSkip,
  updateAnalysisInputs,
}: {
  blameSkip: boolean
  updateAnalysisInputs: (patch: Partial<AnalysisInputs>) => void
}) {
  const controller = useSessionController()
  const blameConfig = useSessionControllerSelector(
    selectAnalysisSidebarBlameConfig,
  )
  const [copyMoveDraft, setCopyMoveDraft] = useState<string | null>(null)
  const commitCopyMoveDraft = useCallback(() => {
    if (copyMoveDraft === null) return
    const parsed = Number(copyMoveDraft)
    const v = Number.isFinite(parsed)
      ? Math.min(4, Math.max(0, Math.trunc(parsed)))
      : 0
    controller.setAnalysisSidebarBlameCopyMove(v)
    setCopyMoveDraft(null)
  }, [copyMoveDraft, controller])

  return (
    <CollapsibleSection title="Blame" sectionKey="blame" showSeparator>
      <div className="flex items-center gap-2">
        <Checkbox
          id="blameSkip"
          checked={blameSkip}
          onCheckedChange={(checked) =>
            updateAnalysisInputs({ blameSkip: checked === true })
          }
        />
        <Label htmlFor="blameSkip" className="text-xs">
          Skip blame analysis
        </Label>
      </div>

      {!blameSkip && (
        <div className="space-y-2 pt-1">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs">Copy/Move</Label>
              <Input
                type="number"
                size="xs"
                min={0}
                max={4}
                step={1}
                className="w-12"
                value={copyMoveDraft ?? String(blameConfig.copyMove)}
                onChange={(event) => setCopyMoveDraft(event.target.value)}
                onBlur={commitCopyMoveDraft}
                onKeyDown={blurOnEnter}
              />
            </div>
            <Text className="text-xs text-muted-foreground">
              {COPY_MOVE_LABELS[blameConfig.copyMove]}
            </Text>
          </div>
        </div>
      )}
    </CollapsibleSection>
  )
}

function FileSelectionSection({
  config,
  configInputResetKey,
  updateAnalysisInputs,
  inputIssues,
}: SidebarInputControls) {
  return (
    <CollapsibleSection
      title="File Selection"
      sectionKey="fileSelection"
      showSeparator
    >
      <div className="space-y-1">
        <Label className="text-xs">Subfolder</Label>
        <Input
          key={`subfolder-${configInputResetKey}`}
          type="text"
          size="xs"
          placeholder="src/"
          defaultValue={config.subfolder ?? ""}
          aria-invalid={inputIssues.subfolder !== undefined || undefined}
          onBlur={(event) =>
            updateAnalysisInputs({ subfolder: event.target.value || undefined })
          }
          onKeyDown={blurOnEnter}
        />
        <FieldIssue message={inputIssues.subfolder} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">File patterns</Label>
        <Input
          key={`include-files-${configInputResetKey}`}
          type="text"
          size="xs"
          placeholder="*.ts"
          defaultValue={config.includeFiles?.join(", ") ?? ""}
          aria-invalid={inputIssues.includeFiles !== undefined || undefined}
          onBlur={(event) => {
            const raw = event.target.value
            updateAnalysisInputs({
              includeFiles: raw
                ? raw
                    .split(",")
                    .map((value) => value.trim())
                    .filter(Boolean)
                : undefined,
            })
          }}
          onKeyDown={blurOnEnter}
        />
        <FieldIssue message={inputIssues.includeFiles} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Extensions</Label>
        <ExtensionTagInput
          size="xs"
          values={config.extensions ?? []}
          onChange={(next) =>
            updateAnalysisInputs({
              extensions: next.length === 0 ? undefined : next,
            })
          }
          placeholder="ts, tsx, js"
          ariaLabel="Extensions"
        />
        <FieldIssue message={inputIssues.extensions} />
      </div>
    </CollapsibleSection>
  )
}

function DateRangeSection({
  config,
  configInputResetKey,
  updateAnalysisInputs,
  inputIssues,
}: SidebarInputControls) {
  return (
    <CollapsibleSection title="Date Range" sectionKey="dateRange" showSeparator>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label className="text-xs">Since</Label>
          <Input
            key={`since-${configInputResetKey}`}
            type="text"
            size="xs"
            placeholder="YYYY-MM-DD"
            defaultValue={config.since ?? ""}
            aria-invalid={inputIssues.since !== undefined || undefined}
            onBlur={(event) =>
              updateAnalysisInputs({ since: event.target.value || undefined })
            }
            onKeyDown={blurOnEnter}
          />
          <FieldIssue message={inputIssues.since} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Until</Label>
          <Input
            key={`until-${configInputResetKey}`}
            type="text"
            size="xs"
            placeholder="YYYY-MM-DD"
            defaultValue={config.until ?? ""}
            aria-invalid={inputIssues.until !== undefined || undefined}
            onBlur={(event) =>
              updateAnalysisInputs({ until: event.target.value || undefined })
            }
            onKeyDown={blurOnEnter}
          />
          <FieldIssue message={inputIssues.until} />
        </div>
      </div>
    </CollapsibleSection>
  )
}

function ExclusionsSection({
  config,
  configInputResetKey,
  updateAnalysisInputs,
  inputIssues,
}: SidebarInputControls) {
  return (
    <CollapsibleSection
      title="Exclusions"
      sectionKey="exclusions"
      showSeparator
    >
      <CommaListInput
        label="Files"
        inputKey={`exclude-files-${configInputResetKey}`}
        placeholder="*.test.ts"
        value={config.excludeFiles}
        issue={inputIssues.excludeFiles}
        onChange={(excludeFiles) => updateAnalysisInputs({ excludeFiles })}
      />
      <CommaListInput
        label="Authors"
        inputKey={`exclude-authors-${configInputResetKey}`}
        placeholder="bot*"
        value={config.excludeAuthors}
        issue={inputIssues.excludeAuthors}
        onChange={(excludeAuthors) => updateAnalysisInputs({ excludeAuthors })}
      />
      <CommaListInput
        label="Emails"
        inputKey={`exclude-emails-${configInputResetKey}`}
        placeholder="noreply@*"
        value={config.excludeEmails}
        issue={inputIssues.excludeEmails}
        onChange={(excludeEmails) => updateAnalysisInputs({ excludeEmails })}
      />
      <CommaListInput
        label="Revisions"
        inputKey={`exclude-revisions-${configInputResetKey}`}
        placeholder="abc1234"
        value={config.excludeRevisions}
        issue={inputIssues.excludeRevisions}
        onChange={(excludeRevisions) =>
          updateAnalysisInputs({ excludeRevisions })
        }
      />
      <CommaListInput
        label="Messages"
        inputKey={`exclude-messages-${configInputResetKey}`}
        placeholder="merge*"
        value={config.excludeMessages}
        issue={inputIssues.excludeMessages}
        onChange={(excludeMessages) =>
          updateAnalysisInputs({ excludeMessages })
        }
      />
    </CollapsibleSection>
  )
}

function CommaListInput({
  label,
  inputKey,
  placeholder,
  value,
  issue,
  onChange,
}: {
  label: string
  inputKey: string
  placeholder: string
  value: string[] | undefined
  issue: string | undefined
  onChange: (value: string[] | undefined) => void
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input
        key={inputKey}
        type="text"
        size="xs"
        placeholder={placeholder}
        defaultValue={value?.join(", ") ?? ""}
        aria-invalid={issue !== undefined || undefined}
        onBlur={(event) => {
          const raw = event.target.value
          onChange(
            raw
              ? raw
                  .split(",")
                  .map((entry) => entry.trim())
                  .filter(Boolean)
              : undefined,
          )
        }}
        onKeyDown={blurOnEnter}
      />
      <FieldIssue message={issue} />
    </div>
  )
}
