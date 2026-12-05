import type { RosterColumnDef } from "../../../common/table-features.js"

const UNNAMED_COLUMN_WIDTHS = {
  usernames: 450,
  usernameCount: 60,
  repoName: 300,
} as const
const UNNAMED_COLUMN_MIN_WIDTHS = {
  usernames: 200,
  usernameCount: 40,
  repoName: 100,
} as const

export type UnnamedTeamRow = {
  teamId: string
  gitUsernames: string[]
  usernameCount: number
  repoNamePreview: string
}

export function unnamedColumnLabel(columnId: string): string {
  const labels: Record<string, string> = {
    usernames: "Git Usernames",
    usernameCount: "#",
    repoName: "Repo Name",
  }
  return labels[columnId] ?? columnId
}

export function createUnnamedColumns(): RosterColumnDef<UnnamedTeamRow>[] {
  return [
    {
      id: "repoName",
      size: UNNAMED_COLUMN_WIDTHS.repoName,
      minSize: UNNAMED_COLUMN_MIN_WIDTHS.repoName,
      accessorFn: (row) => row.repoNamePreview,
      header: () => <span className="font-medium">Repo Name</span>,
      cell: ({ row }) => (
        <span className="block text-sm text-muted-foreground">
          {row.original.repoNamePreview}
        </span>
      ),
    },
    {
      id: "usernames",
      size: UNNAMED_COLUMN_WIDTHS.usernames,
      minSize: UNNAMED_COLUMN_MIN_WIDTHS.usernames,
      accessorFn: (row) => row.gitUsernames.join(" "),
      header: () => <span className="font-medium">Git Usernames</span>,
      cell: ({ row }) => (
        <span className="block text-sm">
          {row.original.gitUsernames.join(", ")}
        </span>
      ),
    },
    {
      id: "usernameCount",
      size: UNNAMED_COLUMN_WIDTHS.usernameCount,
      minSize: UNNAMED_COLUMN_MIN_WIDTHS.usernameCount,
      accessorFn: (row) => row.usernameCount,
      header: () => <span className="font-medium">#</span>,
      cell: ({ row }) => (
        <span className="text-sm">{row.original.usernameCount}</span>
      ),
    },
  ]
}
