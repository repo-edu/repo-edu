import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildCloneAllWorkflowInput,
  type CloneAllListingState,
  type CloneAllPublishedListingInput,
  cloneAllInputIsCurrent,
  cloneAllListingReducer,
  cloneAllListingResultIsCurrent,
  cloneAllResultBelongsToCurrentCommand,
  createCloneAllListingQueryPolicy,
  createCloneAllSafeListingInput,
  extractSubgroupPath,
  initialCloneAllListingState,
  selectCloneAllCanClone,
} from "../components/tabs/groups-assignments/GroupSetGroupsTable/clone-all-repositories.js"
import {
  cachedListingResult,
  firstCredentials,
  initialInput,
  initialPublishedInput,
  listingResult,
  secondCredentials,
} from "./repository-operation-controls-listing.test-support.js"

describe("clone-all listing requests", () => {
  const listedState: CloneAllListingState = {
    filter: initialInput.filter,
    includeArchived: false,
    publishedInput: initialPublishedInput,
  }

  it("starts with no published request", () => {
    assert.equal(initialCloneAllListingState.publishedInput, null)
  })

  it("keeps filter and archived edits local until Search publishes its input", () => {
    const draft = cloneAllListingReducer(
      cloneAllListingReducer(listedState, {
        type: "filter",
        value: " lab-2* ",
      }),
      { type: "include-archived", value: true },
    )
    assert.equal(draft.filter, " lab-2* ")
    assert.equal(draft.includeArchived, true)
    assert.equal(draft.publishedInput, initialPublishedInput)
    const input: CloneAllPublishedListingInput = {
      admissionId: {
        ...initialInput,
        filter: "lab-2*",
        includeArchived: true,
      },
      credentials: secondCredentials,
    }
    const searched = cloneAllListingReducer(draft, { type: "search", input })
    assert.equal(searched.publishedInput, input)
    assert.equal(
      JSON.stringify(
        createCloneAllListingQueryPolicy(input.admissionId).queryKey,
      ).includes("secret-token"),
      false,
    )
  })
})

describe("clone-all admission and clone inputs", () => {
  it("disables cloning immediately for raw input and credential divergence", () => {
    assert.equal(
      cloneAllInputIsCurrent({
        input: initialInput,
        credentials: firstCredentials,
        publishedInput: initialPublishedInput,
      }),
      true,
    )
    assert.equal(
      cloneAllInputIsCurrent({
        input: { ...initialInput, filter: "lab-2*" },
        credentials: firstCredentials,
        publishedInput: initialPublishedInput,
      }),
      false,
    )
    assert.equal(
      cloneAllListingResultIsCurrent(
        initialPublishedInput,
        cachedListingResult,
      ),
      true,
    )
    assert.equal(
      cloneAllListingResultIsCurrent(
        { ...initialPublishedInput, credentials: secondCredentials },
        cachedListingResult,
      ),
      false,
    )
    assert.equal(
      cloneAllInputIsCurrent({
        input: initialInput,
        credentials: secondCredentials,
        publishedInput: initialPublishedInput,
      }),
      false,
    )
    assert.equal(
      cloneAllResultBelongsToCurrentCommand({
        inputIsCurrent: true,
        publishedInput: initialPublishedInput,
        currentTargetDirectory: " /tmp/repos ",
        commandVariables: {
          listingAdmissionId: initialPublishedInput.admissionId,
          targetDirectory: "/tmp/repos",
        },
      }),
      true,
    )
    assert.equal(
      cloneAllResultBelongsToCurrentCommand({
        inputIsCurrent: false,
        publishedInput: initialPublishedInput,
        currentTargetDirectory: "/tmp/repos",
        commandVariables: {
          listingAdmissionId: initialPublishedInput.admissionId,
          targetDirectory: "/tmp/repos",
        },
      }),
      false,
    )
    assert.equal(
      cloneAllResultBelongsToCurrentCommand({
        inputIsCurrent: true,
        publishedInput: initialPublishedInput,
        currentTargetDirectory: "/tmp/other-repos",
        commandVariables: {
          listingAdmissionId: initialPublishedInput.admissionId,
          targetDirectory: "/tmp/repos",
        },
      }),
      false,
    )
  })

  it("builds the safe listing input through one production constructor", () => {
    assert.deepEqual(
      createCloneAllSafeListingInput({
        connectionId: "connection-1",
        namespace: "course-org",
        filter: "lab-*",
        includeArchived: false,
      }),
      initialInput,
    )
    assert.equal(
      createCloneAllSafeListingInput({
        connectionId: null,
        namespace: "course-org",
        filter: "lab-*",
        includeArchived: false,
      }),
      null,
    )
    assert.equal(
      createCloneAllSafeListingInput({
        connectionId: "connection-1",
        namespace: "",
        filter: "lab-*",
        includeArchived: false,
      }),
      null,
    )
  })

  it("requires current success data and a target folder", () => {
    const base = {
      inputIsCurrent: true,
      queryIsSuccess: true,
      listResult: listingResult,
      targetDirectory: "/tmp/repos",
      commandIsPending: false,
    }
    assert.equal(selectCloneAllCanClone(base), true)
    assert.equal(
      selectCloneAllCanClone({ ...base, inputIsCurrent: false }),
      false,
    )
    assert.equal(
      selectCloneAllCanClone({ ...base, targetDirectory: "  " }),
      false,
    )
    assert.equal(
      selectCloneAllCanClone({ ...base, commandIsPending: true }),
      false,
    )
  })

  it("builds an atomic workflow input from the admitted listing", () => {
    const variables = {
      listingAdmissionId: initialPublishedInput.admissionId,
      targetDirectory: " /tmp/repos ",
    }

    const workflowInput = buildCloneAllWorkflowInput({
      variables,
      publishedInput: initialPublishedInput,
      listResult: listingResult,
    })

    assert.equal(workflowInput.credentials, firstCredentials)
    assert.equal(workflowInput.namespace, "course-org")
    assert.equal(workflowInput.targetDirectory, "/tmp/repos")
    assert.deepEqual(workflowInput.repositories, [
      { name: "lab-1", identifier: "team-a/lab-1" },
    ])
  })

  it("extracts only valid subgroup prefixes", () => {
    assert.equal(extractSubgroupPath("team-a/lab-1", "lab-1"), "team-a")
    assert.equal(extractSubgroupPath("lab-1", "lab-1"), null)
    assert.equal(extractSubgroupPath("team-a/not-lab", "lab-1"), null)
  })
})
