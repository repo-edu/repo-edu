import type { Assignment, Group } from "./course.js"
import { slugifyToken } from "./group-naming.js"

const maxSlugLength = 100
export const defaultRepoTemplate = "{group}-{surnames}"

export function slugify(value: string): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
  return slug.slice(0, maxSlugLength).replace(/-+$/g, "")
}

export function expandTemplate(
  template: string,
  assignment: Assignment | null,
  group: Group,
  options?: { surnames?: string; members?: string },
): string {
  return template
    .replaceAll("{assignment}", slugifyToken(assignment?.name ?? ""))
    .replaceAll("{group}", slugifyToken(group.name))
    .replaceAll("{group_id}", group.id)
    .replaceAll("{initials}", "")
    .replaceAll("{surnames}", options?.surnames ?? "")
    .replaceAll("{members}", options?.members ?? "")
}

export function computeRepoName(
  template: string,
  assignment: Assignment | null,
  group: Group,
  options?: { surnames?: string; members?: string },
): string {
  return slugify(expandTemplate(template, assignment, group, options))
}
