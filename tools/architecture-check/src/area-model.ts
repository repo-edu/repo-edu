import * as fs from "node:fs"
import { z } from "zod"

import { repoPathToAbsolute } from "./repo-paths.js"

const idSchema = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)

const patternMemberSchema = z
  .object({
    type: z.literal("pattern"),
    path: z.string().min(1),
  })
  .strict()

const fileMemberSchema = z
  .object({
    type: z.literal("file"),
    path: z.string().min(1),
  })
  .strict()

const memberSchema = z.discriminatedUnion("type", [
  patternMemberSchema,
  fileMemberSchema,
])

const baseAreaSchema = z
  .object({
    id: idSchema,
    name: z.string().min(1),
    kind: z.enum(["partition", "cover"]),
    members: z.array(memberSchema).min(1),
    splitFrom: idSchema.optional(),
  })
  .strict()

const partitionAreaSchema = baseAreaSchema
  .extend({
    kind: z.literal("partition"),
    exclude: z.array(patternMemberSchema).optional(),
  })
  .superRefine((area, context) => {
    for (const member of area.members) {
      if (member.type === "file") {
        context.addIssue({
          code: "custom",
          message: "Partition areas cannot use literal file members.",
          path: ["members"],
        })
      }
    }
  })

const coverAreaSchema = baseAreaSchema
  .extend({
    kind: z.literal("cover"),
    exclude: z.never().optional(),
  })
  .superRefine((area, context) => {
    if (area.id.startsWith("cover-")) return
    context.addIssue({
      code: "custom",
      message: "Cover area IDs must use the cover- prefix.",
      path: ["id"],
    })
  })

const areaSchema = z.discriminatedUnion("kind", [
  partitionAreaSchema,
  coverAreaSchema,
])

const areaModelSchema = z
  .object({
    schemaVersion: z.literal(1),
    areas: z.array(areaSchema).min(1),
  })
  .strict()
  .superRefine((model, context) => {
    const seen = new Set<string>()
    const byId = new Map(model.areas.map((area) => [area.id, area]))
    for (const [index, area] of model.areas.entries()) {
      if (seen.has(area.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate area ID: ${area.id}`,
          path: ["areas", index, "id"],
        })
      }
      seen.add(area.id)

      if (area.splitFrom === area.id) {
        context.addIssue({
          code: "custom",
          message: "splitFrom cannot reference the record's own ID.",
          path: ["areas", index, "splitFrom"],
        })
      }

      if (area.splitFrom !== undefined) {
        const parent = byId.get(area.splitFrom)
        if (parent && parent.kind !== area.kind) {
          context.addIssue({
            code: "custom",
            message: "splitFrom must reference an area with the same kind.",
            path: ["areas", index, "splitFrom"],
          })
        }
      }
    }

    for (const [index, area] of model.areas.entries()) {
      const lineage = new Set<string>()
      let current: string | undefined = area.splitFrom
      while (current !== undefined) {
        if (lineage.has(current)) {
          context.addIssue({
            code: "custom",
            message: `splitFrom lineage contains a cycle at ${current}.`,
            path: ["areas", index, "splitFrom"],
          })
          break
        }

        lineage.add(current)
        current = byId.get(current)?.splitFrom
      }
    }
  })

export type PatternMember = {
  readonly type: "pattern"
  readonly path: string
}

export type FileMember = {
  readonly type: "file"
  readonly path: string
}

export type AreaMember = PatternMember | FileMember

type BaseArea = {
  readonly id: string
  readonly name: string
  readonly members: readonly AreaMember[]
  readonly splitFrom?: string
}

export type PartitionArea = BaseArea & {
  readonly kind: "partition"
  readonly exclude?: readonly PatternMember[]
}

export type CoverArea = BaseArea & {
  readonly kind: "cover"
}

export type AreaRecord = PartitionArea | CoverArea

export type AreaModel = {
  readonly schemaVersion: 1
  readonly areas: readonly AreaRecord[]
}

export type CompiledAreaModel = {
  readonly areas: readonly AreaRecord[]
  readonly partitions: readonly PartitionArea[]
  readonly covers: readonly CoverArea[]
  readonly byId: ReadonlyMap<string, AreaRecord>
  readonly partitionMatchers: ReadonlyMap<string, AreaMatcher>
  readonly coverMatchers: ReadonlyMap<string, AreaMatcher>
}

export type AreaMatcher = {
  readonly includes: readonly RegExp[]
  readonly excludes: readonly RegExp[]
  readonly literalFiles: ReadonlySet<string>
}

export function loadAreaModel(root: string): AreaModel {
  const filePath = repoPathToAbsolute(
    root,
    "tools/architecture-check/src/area-model.json",
  )
  return parseAreaModel(JSON.parse(fs.readFileSync(filePath, "utf8")))
}

export function parseAreaModel(value: unknown): AreaModel {
  return areaModelSchema.parse(value) as AreaModel
}

export function compileAreaModel(model: AreaModel): CompiledAreaModel {
  const byId = new Map(model.areas.map((area) => [area.id, area]))
  const partitions = model.areas.filter(
    (area): area is PartitionArea => area.kind === "partition",
  )
  const covers = model.areas.filter(
    (area): area is CoverArea => area.kind === "cover",
  )

  return {
    areas: model.areas,
    partitions,
    covers,
    byId,
    partitionMatchers: new Map(
      partitions.map((area) => [area.id, compileMatcher(area)]),
    ),
    coverMatchers: new Map(
      covers.map((area) => [area.id, compileMatcher(area)]),
    ),
  }
}

export function compileMatcher(area: AreaRecord): AreaMatcher {
  return {
    includes: area.members
      .filter((member): member is PatternMember => member.type === "pattern")
      .map((member) => new RegExp(member.path)),
    excludes:
      area.kind === "partition"
        ? (area.exclude ?? []).map((member) => new RegExp(member.path))
        : [],
    literalFiles: new Set(
      area.members
        .filter((member) => member.type === "file")
        .map((member) => member.path),
    ),
  }
}

export function matcherMatchesFile(
  matcher: AreaMatcher,
  filePath: string,
): boolean {
  const included =
    matcher.literalFiles.has(filePath) ||
    matcher.includes.some((pattern) => pattern.test(filePath))
  if (!included) return false
  return !matcher.excludes.some((pattern) => pattern.test(filePath))
}
