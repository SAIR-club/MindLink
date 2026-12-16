# Connecting an agent to MindLink

MindLink speaks the Model Context Protocol (MCP) over Streamable HTTP, so any agent that is an MCP client can use it;
nothing here is specific to one agent. Two things connect an agent:

- **The MCP server**: where MindLink's tools are. `mcp.json` (local) and `mcp.shared.json` (shared) give it in the
  common `mcpServers` form.
- **The skill** (`skills/mindlink/SKILL.md`): when to call which tool, in the open Agent Skills format.

## 1. Start MindLink

From the MindLink repository:

```bash
pnpm mindlink            # local mode: one person, loopback, http://127.0.0.1:4321
```

## 2. Add the MCP server

| Mode   | URL                                  | Header                                |
| ------ | ------------------------------------ | ------------------------------------- |
| local  | `http://127.0.0.1:4321/mcp`          | none: loopback needs no token         |
| shared | `https://<your MindLink server>/mcp` | `Authorization: Bearer <agent token>` |

In shared mode, create an agent token for this machine in MindLink first (the token page, or `POST /api/v1/tokens`
with your own token). `mcp.shared.json` reads it from the `MINDLINK_AGENT_TOKEN` environment variable.

If your agent reads an `mcpServers` file, use `mcp.json` or `mcp.shared.json` as it is. Otherwise enter the same URL
and header wherever your agent configures an MCP server over HTTP.

## 3. Give the agent the skill

- An agent that supports Agent Skills: copy `skills/mindlink` into the skills folder it reads.
- Any other agent: put the body of `SKILL.md` (everything after the front matter) in the instructions it reads for
  the project, such as `AGENTS.md`.

Then ask it to list its MCP tools: `project_list`, `project_open`, `workflow_next` and `recall` should be among them.
Start with "我想用 MindLink 学一下 …".

## Reviewing with the person

Three read-only tools let an agent help the person go back over a space. Each takes a space id from `learn_context`
and reads only that person's own space; another person's space or material is refused.

- `search_passages`: the passages of the space's materials that bear on a question, each with its material, page or
  line, and exact words. They are sources to read together, never an answer, and an empty list means the materials do
  not cover it.
- `review_standing`: the items whose latest quiz answer was wrong or partly right, with that answer, its question and
  the passage the question came from. It schedules nothing and is no reason to nag.
- `read_material`: a stretch of one material by character offsets or page, at most 4000 characters a call.

The materials are the only source. Starting or answering a quiz, writing an understanding in the person's own words
and confirming anything stay with the person on the workbench page.

## What the agent may and may not do

The agent proposes; the learner decides. It cannot accept its own suggestions: an agent's credential is refused on
every decision route, and the skill tells it never to try. Candidate understanding waits in MindLink's review page
until the learner accepts, edits or dismisses it.
