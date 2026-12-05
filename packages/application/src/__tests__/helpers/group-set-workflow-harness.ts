import {
  createGroupSetWorkflowHandlers,
  type GroupSetWorkflowPorts,
} from "../../group-set-workflows.js"

export function createGroupSetHarness(options: {
  lms?: Partial<GroupSetWorkflowPorts["lms"]>
  userFile?: {
    readText?: GroupSetWorkflowPorts["userFile"]["readText"]
  }
}) {
  return createGroupSetWorkflowHandlers({
    lms: {
      listGroupSets:
        options.lms?.listGroupSets ??
        (async () => {
          throw new Error("not used")
        }),
      fetchGroupSet:
        options.lms?.fetchGroupSet ??
        (async () => {
          throw new Error("not used")
        }),
    },
    userFile: {
      readText:
        options.userFile?.readText ??
        (async () => {
          throw new Error("not used")
        }),
      writeText: async (reference) => ({
        displayName: reference.displayName,
        mediaType: "text/csv",
        byteLength: 0,
        savedAt: "2026-03-04T10:00:00.000Z",
      }),
    },
  })
}
