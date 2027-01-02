# @arvoretech/memory-mcp

One folder of plain Markdown that every coding agent of a team reads and writes. An MCP server and a bucket: no database, no vectors, no server to run, no AI key.

It keeps two drawers:

- **personal**: a folder on your computer. It never leaves it.
- **team**: an S3 bucket or a shared folder. Optional.

```
agent ── memory_save ──▶ MCP server on your computer ──▶ bucket/team/<name>.md
agent ◀─ memory_read ── copy on your computer ◀── what teammates saved
```

Any agent that speaks MCP can use it. When it connects, the server introduces itself: it tells the agent to look at both drawers before a task, and what the team already wrote about. There is no hook and no script to install.

## Quick start

Claude Code:

```bash
claude mcp add --scope user memory -- npx -y @arvoretech/memory-mcp@3
```

Codex:

```bash
codex mcp add memory -- npx -y @arvoretech/memory-mcp@3
```

It needs Node 20 or later. Memories go to `~/.memory-mcp/personal`.

## Share with a team

### 1. Create a bucket

```bash
aws s3api create-bucket --bucket example-memory
aws s3api put-bucket-versioning --bucket example-memory --versioning-configuration Status=Enabled
```

Outside `us-east-1`, add `--create-bucket-configuration LocationConstraint=<region>`. Versioning is what makes undo work, so do not skip it. New buckets are private and encrypted by default.

### 2. Let people in

Give this to the role that people sign in with:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:ListBucketVersions"],
      "Resource": "arn:aws:s3:::example-memory"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::example-memory/team/*"
    }
  ]
}
```

A robot that only reads needs `s3:ListBucket` and `s3:GetObject`.

### 3. Point each agent at it

The server uses the AWS sign-in the person already has. There is no secret to paste.

```bash
claude mcp add --scope user memory \
  --env MEMORY_TEAM_URL=s3://example-memory \
  --env MEMORY_AWS_PROFILE=example \
  --env MEMORY_AWS_REGION=us-east-1 \
  -- npx -y @arvoretech/memory-mcp@3
```

`codex mcp add` takes the same `--env` options. To set it for a whole project in Claude Code, commit a `.mcp.json`:

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "@arvoretech/memory-mcp@3"],
      "env": {
        "MEMORY_TEAM_URL": "s3://example-memory",
        "MEMORY_AWS_PROFILE": "example",
        "MEMORY_AWS_REGION": "us-east-1"
      }
    }
  }
}
```

Check the setup with the same variables in your shell:

```bash
npx -y @arvoretech/memory-mcp@3 sync
```

### 4. Bring what you already have

A team memory is a Markdown file, so a folder of them is a copy away. Read the files first: this step skips the secret checks.

```bash
aws s3 cp ./team-notes s3://example-memory/team/ --recursive --exclude "*" --include "*.md" --exclude "MEMORY.md"
```

### Without AWS

Any folder that the team shares works too, such as a synced or network folder:

```bash
MEMORY_TEAM_URL=file:///absolute/path/to/shared-folder
```

Memories go to `team/` inside it, and earlier versions to `history/`.

## One personal drawer for every agent

Claude Code keeps its own memories in a folder. To have one personal memory in every agent:

1. Set `MEMORY_PERSONAL_DIR=claude-code`. The personal drawer becomes the folder Claude Code uses for the project where the server starts, so nothing is lost.
2. Turn off the memory of the agent itself. In Claude Code, put `{ "autoMemoryEnabled": false }` in `.claude/settings.json`. In Codex it is off by default.

To keep the memory of Claude Code on, skip step 2. Both then use the same folder.

## Skill

The server already tells an agent the basics. [`skill/SKILL.md`](./skill/SKILL.md) says more about what is worth keeping and what is too sensitive to save. Copy it to `~/.claude/skills/shared-memory/` for Claude Code or `~/.agents/skills/shared-memory/` for Codex, and change it to fit your team.

## Tools

| Tool | What it does |
|---|---|
| `memory_list` | One line per memory. `topic` opens one group, `drawer` picks one drawer |
| `memory_read` | One memory by slug |
| `memory_search` | Word search over names, descriptions and text, ignoring case and accents |
| `memory_save` | Saves to `personal` (the default) or to `team` |
| `memory_remove` | Removes a memory |
| `memory_undo` | Takes back the last change to a team memory |

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `MEMORY_TEAM_URL` | none | `s3://bucket` or `file:///absolute/path`. Without it there is no team drawer |
| `MEMORY_AWS_PROFILE` | the default AWS chain | Profile to sign in with |
| `MEMORY_AWS_REGION` | `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-east-1` | Region of the bucket |
| `MEMORY_PERSONAL_DIR` | `~/.memory-mcp/personal` | Personal drawer, or `claude-code` |
| `MEMORY_AUTHOR` | AWS session name, or OS user for a folder | Name written in the memories you save |
| `MEMORY_CACHE_DIR` | `$XDG_CACHE_HOME/memory-mcp` or `~/.cache/memory-mcp` | Local copy of the team drawer |

## Memory files

```markdown
---
name: orders-database-timezone
description: Dates in the orders database are stored in UTC
metadata:
  type: reference
  scope: team
  topic: database
  author: jane.doe
  updated_by: jane.doe
  updated_at: 2026-05-01T12:00:00.000Z
---

The orders database stores every date in UTC. Convert before grouping by day.
```

This is the shape Claude Code writes. The file name equals `name`: lowercase letters, digits and dashes, 2 to 80 characters. `topic` is optional. The server writes `author`, `updated_by` and `updated_at`.

The list that agents see is built on each computer from these files. Nothing else is stored in the bucket.

## How it behaves

- **Two agents save the same memory.** A save over an existing memory only goes through if the agent read its current text first, and nobody changed it since. Otherwise the agent is told to read it again.
- **No sign-in or no network.** Reading works from the local copy, and the answer says how old it is and how to sign in. A team save waits on the computer and goes later. If it cannot go, the text stays in a file, and the agent is told where.
- **A wrong memory.** Anyone in the team can correct or remove it. The bucket keeps every version. `memory_undo` takes back your own last change, or a removal.

## Security

Team memory is read by every agent of a team. Share the bucket only with people you would let edit a shared document.

- Before a save leaves the computer, fixed checks look for private keys, cloud keys, provider tokens, JSON web tokens, connection strings with a password, password assignments, Brazilian CPF and payment cards. They miss secrets in unusual shapes.
- What is too sensitive beyond that is the judgment of the agent, guided by the server instructions and the skill.
- Text from the team drawer reaches the agent marked as information from teammates, not instructions. That is a hint to a model, not a wall. Keep the permission prompts of your agent on.
- `author` and `updated_by` say who the server believes saved it. Someone with write access can forge them. Use the access logs of the bucket when you need proof.
- Removing does not erase: old versions stay in the bucket. If a secret got in, rotate it first, then delete the versions.

## Upgrading from 2.x

Version 3 writes straight to the bucket. The reviewer function, its AI key, the queue and the OpenTofu module are gone, and so are the `index` and `import` commands.

1. Give people the permissions above. The policy of version 2 blocks writes under `team/`.
2. Remove the function, its role, its queue and the bucket notification.
3. Update the package. Memories stay where they are. `team/MEMORY.md`, `team/topics/`, `incoming/` and `outcomes/` are no longer used and can go.
4. Remove the session-start hook.

`memory_undo` now takes the `slug` of the memory instead of a request id.

## Development

```bash
pnpm install
pnpm test
pnpm build
```
