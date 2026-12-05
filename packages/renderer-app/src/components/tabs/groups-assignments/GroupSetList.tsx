import type { GroupSet } from "@repo-edu/domain/types"
import type { KeyboardEvent } from "react"
import { isLmsGroupSetConnection } from "../../../utils/lms-provider.js"
import { GroupSetItem } from "./GroupSetItem.js"

export type SidebarSelection = { kind: "group-set"; id: string } | null

export type GroupSetRowData = {
  groupSet: GroupSet
  groupCount: number
  assignmentCount: number
}

function buildGroupSetActions(
  groupSet: GroupSet,
  selectGroupSet: () => void,
  setters: {
    setRenameGroupSetTriggerId: (id: string | null) => void
    setSyncGroupSetTriggerId: (id: string | null) => void
    setReimportGroupSetTargetId: (id: string | null) => void
    onExportGroupSet: (groupSet: GroupSet) => void
    setCopyGroupSetSourceId: (id: string | null) => void
    setDeleteGroupSetTargetId: (id: string | null) => void
    setNewAssignmentDialogOpen: (open: boolean) => void
    setPreSelectedGroupSetId: (id: string | null) => void
    allowLmsActions: boolean
  },
) {
  const groupSetId = groupSet.id
  const connection = groupSet.connection
  const kind = connection ? connection.kind : "local"
  const isNameEditable = kind === "local" || kind === "import"
  const isLms = isLmsGroupSetConnection(connection)
  const isImported = kind === "import"
  const isSystem = kind === "system"

  const withSelect = (fn: () => void) => () => {
    selectGroupSet()
    fn()
  }

  return {
    onAddAssignment: withSelect(() => {
      setters.setPreSelectedGroupSetId(groupSetId)
      setters.setNewAssignmentDialogOpen(true)
    }),
    onStartRename: isNameEditable
      ? () => setters.setRenameGroupSetTriggerId(groupSetId)
      : undefined,
    onSync:
      isLms && setters.allowLmsActions
        ? withSelect(() => setters.setSyncGroupSetTriggerId(groupSetId))
        : undefined,
    onReimport: isImported
      ? withSelect(() => setters.setReimportGroupSetTargetId(groupSetId))
      : undefined,
    onExport: withSelect(() => setters.onExportGroupSet(groupSet)),
    onCopy:
      groupSet.nameMode === "named"
        ? withSelect(() => setters.setCopyGroupSetSourceId(groupSetId))
        : undefined,
    onDelete: !isSystem
      ? withSelect(() => setters.setDeleteGroupSetTargetId(groupSetId))
      : undefined,
  }
}

export function GroupSetList({
  rows,
  selection,
  activeItemId,
  editingGroupSetId,
  busyGroupSetId,
  disabled,
  onSelect,
  onKeyDown,
  onRenameSubmit,
  onRenameCancel,
  actionSetters,
}: {
  rows: GroupSetRowData[]
  selection: SidebarSelection
  activeItemId: string | null
  editingGroupSetId: string | null
  busyGroupSetId: string | null
  disabled: boolean
  onSelect: (selection: SidebarSelection) => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  onRenameSubmit: (groupSetId: string, newName: string) => void
  onRenameCancel: () => void
  actionSetters: Parameters<typeof buildGroupSetActions>[2]
}) {
  return (
    <div className="space-y-0.5">
      {rows.map(({ groupSet, groupCount, assignmentCount }) => (
        <GroupSetItem
          key={groupSet.id}
          groupSet={groupSet}
          groupCount={groupCount}
          assignmentCount={assignmentCount}
          selection={selection}
          onSelect={onSelect}
          actions={buildGroupSetActions(
            groupSet,
            () => onSelect({ kind: "group-set", id: groupSet.id }),
            actionSetters,
          )}
          isEditing={editingGroupSetId === groupSet.id}
          onRenameSubmit={(newName) => onRenameSubmit(groupSet.id, newName)}
          onRenameCancel={onRenameCancel}
          disabled={disabled}
          isBusy={busyGroupSetId === groupSet.id}
          tabIndex={activeItemId === `group-set:${groupSet.id}` ? 0 : -1}
          onKeyDown={onKeyDown}
        />
      ))}
    </div>
  )
}
