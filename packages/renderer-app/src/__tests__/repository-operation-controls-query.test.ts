import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import {
  type CloneAllListingResult,
  createCloneAllListingQueryPolicy,
  fetchCloneAllListing,
} from "../components/tabs/groups-assignments/GroupSetGroupsTable/clone-all-repositories.js"
import {
  cachedListingResult,
  initialPublishedInput,
  listingResult,
} from "./repository-operation-controls-listing.test-support.js"
import {
  commitPreparation,
  deferred,
  makeSettings,
  resetStores,
  startController,
  testSessionStart,
  workflowClient,
} from "./session-controller.test-support.js"

describe("clone-all query ownership", () => {
  for (const ending of ["input change", "panel closure"] as const) {
    it(`keeps the listing body on ${ending}`, async (t) => {
      resetStores()
      const entered = deferred<void>()
      const release = deferred<void>()
      const controller = startController({
        workflowClient: workflowClient(async (id) => {
          if (id === "course.list") return []
          if (id === "settings.loadApp") return makeSettings()
          if (id === "repo.listNamespace") {
            entered.resolve()
            await release.promise
            return listingResult
          }
          assert.fail(id)
        }),
      })
      const queryClient = new QueryClient()
      t.after(() => {
        controller.dispose()
        queryClient.clear()
      })
      await controller.waitForIdle()
      const policy = createCloneAllListingQueryPolicy(
        initialPublishedInput.admissionId,
      )
      const observer = new QueryObserver<CloneAllListingResult>(queryClient, {
        ...policy,
        enabled: false,
      })
      const unsubscribe = observer.subscribe(() => {})
      t.after(unsubscribe)
      const listing = fetchCloneAllListing(
        testSessionStart("cloneAllSearch"),
        controller.operations,
        queryClient,
        initialPublishedInput,
      )
      await entered.promise
      if (ending === "input change") {
        observer.setOptions({
          ...createCloneAllListingQueryPolicy({
            ...initialPublishedInput.admissionId,
            filter: "lab-2*",
          }),
          enabled: false,
        })
      } else unsubscribe()
      assert.equal(
        queryClient.getQueryState(policy.queryKey)?.fetchStatus,
        "fetching",
      )
      let closed = false
      const closing = controller.requestClose(commitPreparation).then(() => {
        closed = true
        assert.deepEqual(
          queryClient.getQueryData(policy.queryKey),
          cachedListingResult,
        )
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(closed, false)
      release.resolve()
      await Promise.all([listing, closing])
      assert.equal(closed, true)
    })
  }

  it("keeps the disabled listing query idle", () => {
    const queryClient = new QueryClient()
    let fetchCount = 0
    const observer = new QueryObserver(queryClient, {
      ...createCloneAllListingQueryPolicy(null),
      enabled: false,
      queryFn: async () => {
        fetchCount++
        return listingResult
      },
    })
    const unsubscribe = observer.subscribe(() => {})

    try {
      const result = observer.getCurrentResult()
      assert.equal(result.status, "pending")
      assert.equal(result.fetchStatus, "idle")
      assert.equal(result.data, undefined)
      assert.equal(fetchCount, 0)
    } finally {
      unsubscribe()
    }
  })

  it("uses panel-local listing retention", () => {
    const policy = createCloneAllListingQueryPolicy(
      initialPublishedInput.admissionId,
    )
    assert.equal(policy.staleTime, 0)
    assert.equal(policy.gcTime, 0)
    assert.equal(policy.refetchOnMount, false)
    assert.equal(policy.retry, false)
    assert.equal(policy.refetchOnWindowFocus, false)
    assert.equal(policy.refetchOnReconnect, false)
  })

  it("keeps a cached listing while the same search is cancelled", async (t) => {
    resetStores()
    const entered = deferred<void>()
    const release = deferred<void>()
    const controller = startController({
      workflowClient: workflowClient(async (id) => {
        if (id === "course.list") return []
        if (id === "settings.loadApp") return makeSettings()
        if (id === "repo.listNamespace") {
          entered.resolve()
          await release.promise
          return listingResult
        }
        assert.fail(id)
      }),
    })
    const queryClient = new QueryClient()
    t.after(() => {
      release.resolve()
      controller.dispose()
      queryClient.clear()
    })
    await controller.waitForIdle()
    const policy = createCloneAllListingQueryPolicy(
      initialPublishedInput.admissionId,
    )
    queryClient.setQueryData(policy.queryKey, cachedListingResult)
    const observer = new QueryObserver<CloneAllListingResult>(queryClient, {
      ...policy,
      enabled: false,
    })
    const unsubscribe = observer.subscribe(() => {})
    t.after(unsubscribe)

    const listing = fetchCloneAllListing(
      testSessionStart("cloneAllSearch"),
      controller.operations,
      queryClient,
      initialPublishedInput,
    )
    await entered.promise
    assert.deepEqual(observer.getCurrentResult().data, cachedListingResult)

    controller.operations.stop("repo.listNamespace")
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(observer.getCurrentResult().data, cachedListingResult)
    assert.deepEqual(
      queryClient.getQueryData(policy.queryKey),
      cachedListingResult,
    )

    release.resolve()
    await listing.catch(() => undefined)
  })
})
