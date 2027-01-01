# @arvoretech/memory-mcp

One folder of plain Markdown that every coding agent of a team reads. No database, no vectors, no server to run.

It keeps two drawers:

- **personal**: a folder on your computer. It never leaves it. Memories are born here unless they clearly belong to the team.
- **team**: a shared S3 bucket or a shared folder. Optional.

With S3, no agent and no person writes the team drawer directly. A save is a request, and a reviewer function decides whether it is shared.

## Quick start, alone

```bash
npm install -g @arvoretech/memory-mcp
```

Claude Code:

```bash
claude mcp add --scope user memory -- memory-mcp
```

Codex:

```bash
codex mcp add memory -- memory-mcp
```

It needs Node 20 or later. Memories go to `~/.memory-mcp/personal`.

## Quick start, team on S3

### 1. Create the bucket and the reviewer

Store the API key of an OpenAI-compatible endpoint in AWS Secrets Manager. The secret value is the key itself, not JSON.

Then use the OpenTofu module. Pin `ref` to a commit or tag you reviewed.

```hcl
module "memory" {
  source = "git::https://github.com/arvoreeducacao-oss/arvore-mcp-servers.git//packages/memory/deploy/aws?ref=<commit>"

  name             = "example-memory"
  ai_endpoint_url  = "https://ai.example.com/v1"
  model            = "<a model your endpoint serves>"
  ai_key_secret_id = "example/memory-ai-key"

  people = {
    role_arn_patterns = ["arn:aws:iam::111111111111:role/aws-reserved/sso.amazonaws.com/*AWSReservedSSO_Developer_*"]
    user_tag          = "user"
  }

  readers = []
  robots  = {}

  tags = { service = "memory" }
}
```

| Input | Required | What it is |
|---|---|---|
| `name` | yes | Bucket name, and prefix of the other resources |
| `ai_endpoint_url` | yes | Base URL of the endpoint, `https` only. The reviewer calls `/chat/completions` under it |
| `model` | yes | Model to ask for. It has no default |
| `ai_key_secret_id` | yes | Name or ARN of the secret with the key |
| `people` | yes | `role_arn_patterns`: roles that people use. `user_tag`: session tag that holds the user name |
| `readers` | no | Role ARNs or patterns that only read |
| `robots` | no | Map of exact role ARN to author name |
| `tags` | no | Tags for every resource that accepts them |

Outputs: `team_url`, `region`, `bucket_name`, `bucket_arn`, `kms_key_arn`, `reviewer_function_name`, `reviewer_role_arn`, `log_group_name`, `failure_queue_url`, `failure_queue_arn`.

### 2. Let people in

Each person writes only under `incoming/<their user name>/`. The policy reads that name from the session tag named by `user_tag`, and the client uses the AWS session name. **Both must be the same value.**

With IAM Identity Center, the session name is the user name. Turn on *attributes for access control* and add an attribute with the key of `user_tag` whose value is the user name. A session without the tag cannot write.

The roles need no extra identity policy in the same account: the bucket and key policies grant the access. A permission boundary or a service control policy can still block it.

### 3. Set up each computer

Put this in your shell profile:

```bash
export MEMORY_TEAM_URL=s3://example-memory
export MEMORY_AWS_PROFILE=example
export MEMORY_AWS_REGION=us-east-1
```

```bash
aws sso login --profile example
memory-mcp sync
```

### 4. Bring what you already have (optional)

```bash
memory-mcp import ./team-notes --topic-from-index
```

**`import` asks to share every memory file of that folder.** Point it at a folder you chose on purpose, not at your whole personal memory. It skips files marked `scope: personal`, and it holds files that fail the fixed checks. Whatever it sends goes to the bucket and to the AI endpoint. It is safe to run again.

## Team on a shared folder

```bash
export MEMORY_TEAM_URL=file:///absolute/path/to/shared-folder
```

The same shape and secret checks run on your computer and the file is written directly. There is **no AI review and no access control** beyond the permissions of the folder. Use it for a small team that trusts everyone who can write there.

## Claude Code

### MCP server

```bash
claude mcp add --scope user \
  --env MEMORY_TEAM_URL=s3://example-memory \
  --env MEMORY_AWS_PROFILE=example \
  --env MEMORY_AWS_REGION=us-east-1 \
  --transport stdio memory -- memory-mcp
```

Or commit a `.mcp.json` to a project:

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "@arvoretech/memory-mcp@2"],
      "env": {
        "MEMORY_TEAM_URL": "s3://example-memory",
        "MEMORY_AWS_PROFILE": "${MEMORY_AWS_PROFILE:-example}",
        "MEMORY_AWS_REGION": "us-east-1"
      }
    }
  }
}
```

### One personal folder for both

Point the auto memory of Claude Code at the personal drawer, in `~/.claude/settings.json`:

```json
{
  "autoMemoryDirectory": "~/.memory-mcp/personal"
}
```

Claude Code then writes its own memories there and loads the start of `MEMORY.md` by itself. The default is one folder per project; with this setting, all projects share one.

### Load the team index at session start

In the same `settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "MEMORY_TEAM_URL=s3://example-memory MEMORY_AWS_PROFILE=example MEMORY_AWS_REGION=us-east-1 memory-mcp index --team-only"
          }
        ]
      }
    ]
  }
}
```

Use `--team-only` with `autoMemoryDirectory`, so the personal index is not loaded twice. Without that setting, drop the flag.

### Skill

```bash
mkdir -p ~/.claude/skills/shared-memory
cp "$(npm root -g)/@arvoretech/memory-mcp/skill/SKILL.md" ~/.claude/skills/shared-memory/
```

## Codex

### MCP server

In `~/.codex/config.toml`:

```toml
[mcp_servers.memory]
command = "memory-mcp"
env = { MEMORY_TEAM_URL = "s3://example-memory", MEMORY_AWS_PROFILE = "example", MEMORY_AWS_REGION = "us-east-1" }
tool_timeout_sec = 60
```

### Load the indexes at session start

In `~/.codex/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "MEMORY_TEAM_URL=s3://example-memory MEMORY_AWS_PROFILE=example MEMORY_AWS_REGION=us-east-1 memory-mcp index --max-chars 6000"
          }
        ]
      }
    ]
  }
}
```

Codex runs a new or changed hook only after you review and trust it with `/hooks`. Codex also shortens long hook output, which is why the example asks for less text.

### Skill

```bash
mkdir -p ~/.agents/skills/shared-memory
cp "$(npm root -g)/@arvoretech/memory-mcp/skill/SKILL.md" ~/.agents/skills/shared-memory/
```

### What is not possible

Codex has its own memory feature, and we found no setting that points it at another folder. The personal drawer reaches Codex through the MCP tools and the hook above, not through Codex memories.

## Tools

| Tool | What it does |
|---|---|
| `memory_list` | Index of both drawers. `topic` opens one group |
| `memory_read` | One memory by slug, from either drawer |
| `memory_search` | Word search over names, descriptions and text, ignoring case and accents |
| `memory_save` | Saves to `personal` (the default) or asks to share with `team`, and waits up to 25 s for the answer |
| `memory_remove` | Removes a personal memory, or asks to remove a team memory you wrote first |
| `memory_undo` | Undoes a team save of yours by its request id |

## Command line

```
memory-mcp                                        MCP server over stdio
memory-mcp index [--team-only] [--max-chars <n>]  print the indexes, for a session-start hook
memory-mcp sync [--quiet]                         refresh the team cache and send what is waiting
memory-mcp import <folder> [--topic-from-index]   send every memory file of a folder to the team
memory-mcp --version
memory-mcp --help
```

`index` answers from the local cache and always exits 0, so it never breaks a session. Only the first run waits a few seconds for the bucket. It shortens its output to fit `--max-chars`, 9500 by default.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `MEMORY_PERSONAL_DIR` | `~/.memory-mcp/personal` | Personal drawer |
| `MEMORY_TEAM_URL` | none | `s3://bucket` or `file:///absolute/path`. Without it there is no team drawer |
| `MEMORY_CACHE_DIR` | `$XDG_CACHE_HOME/memory-mcp` or `~/.cache/memory-mcp` | Local mirror of the team drawer |
| `MEMORY_AWS_PROFILE` | the default AWS chain | Profile to sign in with |
| `MEMORY_AWS_REGION` | `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-east-1` | Region of the bucket |
| `MEMORY_AUTHOR` | AWS session name, or OS user for `file://` | Only for `file://` and robots |

The drawer sits at the root of the bucket, because the review function and its permissions look there.

### Without a sign-in or a network

Reading works from the local mirror, and the answer says how old it is and how to sign in again. A team save waits in `<personal>/.outbox/` and goes on the next successful sync. A request that is rejected after waiting is kept in `<personal>/.outbox/returned/`.

## Memory files

```markdown
---
name: orders-database-timezone
description: Dates in the orders database are stored in UTC
metadata:
  type: reference
  scope: team
  topic: database
---

The orders database stores every date in UTC. Convert before grouping by day.
```

This is the shape Claude Code writes. `type` is `user`, `feedback`, `project` or `reference`. `topic` is optional, and extra keys are kept. The file name equals `name`: lowercase letters, digits and dashes, 2 to 80 characters.

The reviewer sets `metadata.author`, `updated_by`, `updated_at` and `request`, whatever the sender put there.

### Team index

`team/MEMORY.md` is generated, never edited:

```
## database
- [orders-database-timezone](orders-database-timezone.md) — Dates in the orders database are stored in UTC
```

It has at most 180 lines and 24 KB. When it does not fit, the biggest topic becomes one line that points to `topics/<topic>.md`.

## Security model

Team memory is read by every agent of a team, as context. Treat a write to it like a change to shared instructions.

1. **Identity.** The bucket policy ties `incoming/<author>/` to the session. Only the reviewer role writes or deletes under `team/` and `outcomes/`, an administrator included. The reviewer takes the author from the path, never from the file.
2. **Fixed checks, no AI.** Size, shape, hidden characters, private keys, cloud keys, provider tokens, JSON web tokens, connection strings with a password, password assignments, Brazilian CPF and payment cards. They run on your computer before anything is sent, and again in the reviewer. The answer names the kind, never the value.
3. **AI review.** It holds personal matters, customer or student data, attempts to take over an agent, preferences of one person, things that are not durable facts, and changes that silently delete or contradict knowledge. Any error or unexpected answer means the memory is not shared.
4. **Framing.** Text from the team drawer reaches the agent marked as information from teammates, not instructions.
5. **Traceability.** Each team file records who wrote it. The sender can undo a save, and the bucket keeps versions.

None of this makes a memory trustworthy. An AI review can be fooled, and framing is a hint to a model, not a wall. Keep the permission prompts of your agent on.

The endpoint you configure receives the text of each request, and the current text of the memory it changes. Choose one that is allowed to see it. The reviewer logs ids, authors, actions, statuses and error codes, never content.

## Limits

- **Removing does not erase.** Old versions stay in the bucket, and the policy stops everyone but the reviewer from deleting them. If a secret got in, rotate it first, then change the policy to delete the versions.
- **Reading is not isolated from broad roles.** A principal whose own IAM policy grants S3 and KMS read on everything can read the team drawer and the outcomes.
- **Account administrators can change the policies or the function.** The explicit Deny stops mistakes and ordinary roles, not someone who can edit it.
- **The session tag must come from the identity provider.** A role that lets its caller choose tags and session names lets that caller write as someone else.
- **A robot role must not also match a `people` pattern.** It would not be able to write.
- The bucket policy has a 20 KB limit, so a long list of robots or role patterns will not fit.
- The reviewer reserves a concurrency of 1. The account needs unreserved concurrency to spare.
- A request that fails after every retry gets a `failed` answer when possible. Its event goes to the failure queue, so watch that queue.
- `tofu destroy` stops at the bucket, which is not empty. Delete every object version, then run it again.
- The fixed checks miss secrets in unusual shapes, and sometimes hold harmless text.
- `file://` has no review and no identity: anyone who can write the folder can write any memory under any name.

## Upgrading from 1.x

Version 2 replaces the vector store and the embeddings. The tools and settings changed, and `MEMORY_PATH` is no longer read. Version 1 files are not picked up. To keep one, copy it as `<slug>.md`, add a `description` line to its front matter, then save or import it.

## Development

```bash
pnpm install
pnpm test
pnpm build
pnpm bundle
```

`pnpm bundle` writes `deploy/aws/reviewer.mjs` from the TypeScript sources. Commit it after any change to `src/core` or `src/reviewer`; a test fails when it is stale.
