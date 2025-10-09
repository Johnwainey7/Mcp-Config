#!/usr/bin/env node
import 'dotenv/config';
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
    ErrorCode,
    McpError,
} from "@modelcontextprotocol/sdk/types.js";
import type {
    Tool,
    CallToolResult,
    TextContent,
} from "@modelcontextprotocol/sdk/types.js";
import { Octokit } from "@octokit/rest";
import { z } from "zod";

interface GitHubConfig {
  token: string;
}

// Define the schema for create-issue tool parameters
const CreateIssueRequestSchema = z.object({
  title: z.string().describe("The title of the issue"),
  body: z.string().optional().describe("The body/description of the issue"),
  owner: z.string().describe("The repository owner (username or organization)"),
  repo: z.string().describe("The repository name"),
  labels: z.array(z.string()).optional().describe("Labels to add to the issue"),
  assignees: z.array(z.string()).optional().describe("Usernames to assign to the issue"),
});

// Schemas for repository discovery and documentation retrieval
const ListUserReposRequestSchema = z.object({
  username: z.string().optional().describe("GitHub username; defaults to authenticated user"),
  visibility: z.enum(["all", "public", "private"]).optional().default("all"),
  per_page: z.number().int().min(1).max(100).optional().default(50),
  page: z.number().int().min(1).optional().default(1),
});

const ListOrgReposRequestSchema = z.object({
  org: z.string().describe("Organization login"),
  type: z.enum(["all", "public", "private", "forks", "sources", "member"]).optional().default("all"),
  per_page: z.number().int().min(1).max(100).optional().default(50),
  page: z.number().int().min(1).optional().default(1),
});

const SearchReposRequestSchema = z.object({
  q: z.string().min(1).describe("Search query (GitHub search syntax)"),
  sort: z.enum(["stars", "forks", "help-wanted-issues", "updated"]).optional(),
  order: z.enum(["desc", "asc"]).optional().default("desc"),
  per_page: z.number().int().min(1).max(100).optional().default(30),
  page: z.number().int().min(1).optional().default(1),
});

const GetReadmeRequestSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: z.string().optional().describe("Branch, tag, or commit SHA. Defaults to default branch"),
});

const ListDocsRequestSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: z.string().optional().describe("Branch, tag, or commit SHA. Defaults to default branch"),
});

const GetFileRequestSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  path: z.string().min(1).describe("File path in the repository"),
  ref: z.string().optional().describe("Branch, tag, or commit SHA. Defaults to default branch"),
});

class GitHubMCPServer { 
  private octokit: Octokit;
  private server: Server;

  constructor(config: GitHubConfig) {
    this.octokit = new Octokit({
      auth: config.token,
    });
    this.server = new Server(
      {
        name: "github-mcp-server",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );
    
    this.setupHandlers();
  }

  private setupHandlers() {
    // Handle tool listing
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "create-issue",
          description: "Create a new GitHub issue",
          inputSchema: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "The title of the issue"
              },
              body: {
                type: "string",
                description: "The body/description of the issue"
              },
              owner: {
                type: "string",
                description: "The repository owner (username or organization)"
              },
              repo: {
                type: "string",
                description: "The repository name"
              },
              labels: {
                type: "array",
                items: { type: "string" },
                description: "Labels to add to the issue"
              },
              assignees: {
                type: "array",
                items: { type: "string" },
                description: "Usernames to assign to the issue"
              }
            },
            required: ["title", "owner", "repo"]
          }
        } as Tool,
        {
          name: "list-user-repos",
          description: "List repositories for a user (or the authenticated user)",
          inputSchema: {
            type: "object",
            properties: {
              username: { type: "string", description: "GitHub username; defaults to authenticated user" },
              visibility: { type: "string", enum: ["all", "public", "private"], default: "all" },
              per_page: { type: "integer", minimum: 1, maximum: 100, default: 50 },
              page: { type: "integer", minimum: 1, default: 1 }
            }
          }
        } as Tool,
        {
          name: "list-org-repos",
          description: "List repositories in an organization",
          inputSchema: {
            type: "object",
            properties: {
              org: { type: "string", description: "Organization login" },
              type: { type: "string", enum: ["all", "public", "private", "forks", "sources", "member"], default: "all" },
              per_page: { type: "integer", minimum: 1, maximum: 100, default: 50 },
              page: { type: "integer", minimum: 1, default: 1 }
            },
            required: ["org"]
          }
        } as Tool,
        {
          name: "search-repos",
          description: "Search public repositories using GitHub search syntax",
          inputSchema: {
            type: "object",
            properties: {
              q: { type: "string", description: "Search query" },
              sort: { type: "string", enum: ["stars", "forks", "help-wanted-issues", "updated"] },
              order: { type: "string", enum: ["desc", "asc"], default: "desc" },
              per_page: { type: "integer", minimum: 1, maximum: 100, default: 30 },
              page: { type: "integer", minimum: 1, default: 1 }
            },
            required: ["q"]
          }
        } as Tool,
        {
          name: "get-readme",
          description: "Get the repository README (decoded to text)",
          inputSchema: {
            type: "object",
            properties: {
              owner: { type: "string" },
              repo: { type: "string" },
              ref: { type: "string", description: "Branch, tag, or commit SHA" }
            },
            required: ["owner", "repo"]
          }
        } as Tool,
        {
          name: "list-docs",
          description: "List markdown documentation files in common docs paths",
          inputSchema: {
            type: "object",
            properties: {
              owner: { type: "string" },
              repo: { type: "string" },
              ref: { type: "string", description: "Branch, tag, or commit SHA" }
            },
            required: ["owner", "repo"]
          }
        } as Tool,
        {
          name: "get-file",
          description: "Get a file's text content from a repository",
          inputSchema: {
            type: "object",
            properties: {
              owner: { type: "string" },
              repo: { type: "string" },
              path: { type: "string", description: "Path within the repository" },
              ref: { type: "string", description: "Branch, tag, or commit SHA" }
            },
            required: ["owner", "repo", "path"]
          }
        } as Tool,
      ],
    }));

    // Handle tool execution
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      if (name === "create-issue") {
        try {
          // Validate input parameters
          const validatedArgs = CreateIssueRequestSchema.parse(args);
          
          // Create the issue using GitHub API
          const response = await this.octokit.rest.issues.create({
            owner: validatedArgs.owner,
            repo: validatedArgs.repo,
            title: validatedArgs.title,
            body: validatedArgs.body,
            labels: validatedArgs.labels,
            assignees: validatedArgs.assignees,
          });

          return {
            content: [
              {
                type: "text",
                text: `Successfully created issue #${response.data.number}: ${response.data.title}\nURL: ${response.data.html_url}`,
              } as TextContent,
            ],
          } as CallToolResult;
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(
              ErrorCode.InvalidParams,
              `Invalid parameters: ${error.errors.map(e => e.message).join(", ")}`
            );
          }
          
          if (error instanceof Error) {
            throw new McpError(
              ErrorCode.InternalError,
              `Failed to create issue: ${error.message}`
            );
          }
          
          throw new McpError(
            ErrorCode.InternalError,
            "An unknown error occurred while creating the issue"
          );
        }
      }

      if (name === "list-user-repos") {
        try {
          const params = ListUserReposRequestSchema.parse(args);
          if (params.username) {
            const res = await this.octokit.rest.repos.listForUser({
              username: params.username,
              per_page: params.per_page,
              page: params.page,
              type: "all",
            });
            let repos = res.data;
            if (params.visibility !== "all") {
              const wantPrivate = params.visibility === "private";
              repos = repos.filter(r => !!r.private === wantPrivate);
            }
            const items = repos.map(r => ({
              name: r.name,
              full_name: r.full_name,
              private: r.private,
              description: r.description,
              default_branch: r.default_branch,
              html_url: r.html_url,
              language: r.language,
              stargazers_count: r.stargazers_count,
              forks_count: r.forks_count,
              updated_at: r.updated_at,
            }));
            return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] } as CallToolResult;
          } else {
            const res = await this.octokit.rest.repos.listForAuthenticatedUser({
              visibility: params.visibility === "all" ? undefined : params.visibility,
              per_page: params.per_page,
              page: params.page,
            });
            const items = res.data.map(r => ({
              name: r.name,
              full_name: r.full_name,
              private: r.private,
              description: r.description,
              default_branch: r.default_branch,
              html_url: r.html_url,
              language: r.language,
              stargazers_count: r.stargazers_count,
              forks_count: r.forks_count,
              updated_at: r.updated_at,
            }));
            return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] } as CallToolResult;
          }
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid parameters: ${error.message}`);
          }
          if (error instanceof Error) {
            throw new McpError(ErrorCode.InternalError, `Failed to list user repos: ${error.message}`);
          }
          throw new McpError(ErrorCode.InternalError, "Unknown error listing user repos");
        }
      }

      if (name === "list-org-repos") {
        try {
          const params = ListOrgReposRequestSchema.parse(args);
          const res = await this.octokit.rest.repos.listForOrg({
            org: params.org,
            type: params.type,
            per_page: params.per_page,
            page: params.page,
          });
          const items = res.data.map(r => ({
            name: r.name,
            full_name: r.full_name,
            private: r.private,
            description: r.description,
            default_branch: r.default_branch,
            html_url: r.html_url,
            language: r.language,
            stargazers_count: r.stargazers_count,
            forks_count: r.forks_count,
            updated_at: r.updated_at,
          }));
          return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] } as CallToolResult;
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid parameters: ${error.message}`);
          }
          if (error instanceof Error) {
            throw new McpError(ErrorCode.InternalError, `Failed to list org repos: ${error.message}`);
          }
          throw new McpError(ErrorCode.InternalError, "Unknown error listing org repos");
        }
      }

      if (name === "search-repos") {
        try {
          const params = SearchReposRequestSchema.parse(args);
          const res = await this.octokit.rest.search.repos({
            q: params.q,
            sort: params.sort,
            order: params.order,
            per_page: params.per_page,
            page: params.page,
          });
          const items = res.data.items.map(r => ({
            name: r.name,
            full_name: r.full_name,
            description: r.description,
            html_url: r.html_url,
            language: r.language,
            stargazers_count: r.stargazers_count,
            forks_count: r.forks_count,
            updated_at: r.updated_at,
          }));
          return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] } as CallToolResult;
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid parameters: ${error.message}`);
          }
          if (error instanceof Error) {
            throw new McpError(ErrorCode.InternalError, `Failed to search repos: ${error.message}`);
          }
          throw new McpError(ErrorCode.InternalError, "Unknown error searching repos");
        }
      }

      if (name === "get-readme") {
        try {
          const params = GetReadmeRequestSchema.parse(args);
          const res = await this.octokit.rest.repos.getReadme({
            owner: params.owner,
            repo: params.repo,
            ref: params.ref,
            mediaType: { format: "raw" },
          });
          const text = typeof res.data === "string" ? res.data : (res.data as unknown as { content?: string }).content || "";
          return { content: [{ type: "text", text }] } as CallToolResult;
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid parameters: ${error.message}`);
          }
          if (error instanceof Error) {
            throw new McpError(ErrorCode.InternalError, `Failed to get README: ${error.message}`);
          }
          throw new McpError(ErrorCode.InternalError, "Unknown error getting README");
        }
      }

      if (name === "list-docs") {
        try {
          const params = ListDocsRequestSchema.parse(args);
          const docsPaths = ["docs", ".github", "documentation"];
          const mdFiles: Array<{ path: string; type: string; size: number } > = [];
          for (const base of docsPaths) {
            try {
              const tree = await this.octokit.rest.repos.getContent({
                owner: params.owner,
                repo: params.repo,
                path: base,
                ref: params.ref,
              });
              const entries = Array.isArray(tree.data) ? tree.data : [];
              for (const entry of entries) {
                if (entry.type === "file" && /\.mdx?$/.test(entry.name)) {
                  mdFiles.push({ path: entry.path!, type: entry.type, size: entry.size! });
                }
              }
            } catch (_) {
              // ignore missing folders
            }
          }
          // Also check top-level markdown files
          try {
            const root = await this.octokit.rest.repos.getContent({ owner: params.owner, repo: params.repo, path: "", ref: params.ref });
            const entries = Array.isArray(root.data) ? root.data : [];
            for (const entry of entries) {
              if (entry.type === "file" && /\.mdx?$/.test(entry.name)) {
                mdFiles.push({ path: entry.path!, type: entry.type, size: entry.size! });
              }
            }
          } catch (_) {}
          return { content: [{ type: "text", text: JSON.stringify(mdFiles, null, 2) }] } as CallToolResult;
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid parameters: ${error.message}`);
          }
          if (error instanceof Error) {
            throw new McpError(ErrorCode.InternalError, `Failed to list docs: ${error.message}`);
          }
          throw new McpError(ErrorCode.InternalError, "Unknown error listing docs");
        }
      }

      if (name === "get-file") {
        try {
          const params = GetFileRequestSchema.parse(args);
          const res = await this.octokit.rest.repos.getContent({
            owner: params.owner,
            repo: params.repo,
            path: params.path,
            ref: params.ref,
            mediaType: { format: "raw" },
          });
          const text = typeof res.data === "string" ? res.data : (res.data as unknown as { content?: string }).content || "";
          return { content: [{ type: "text", text }] } as CallToolResult;
        } catch (error) {
          if (error instanceof z.ZodError) {
            throw new McpError(ErrorCode.InvalidParams, `Invalid parameters: ${error.message}`);
          }
          if (error instanceof Error) {
            throw new McpError(ErrorCode.InternalError, `Failed to get file: ${error.message}`);
          }
          throw new McpError(ErrorCode.InternalError, "Unknown error getting file");
        }
      }

      throw new McpError(
        ErrorCode.MethodNotFound,
        `Unknown tool: ${name}`
      );
    });
  }

  async start() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error("GitHub MCP Server started");
  }
}

// Main execution
async function main() {
  const token = process.env.GITHUB_TOKEN;
  
  if (!token) {
    console.error("Error: GITHUB_TOKEN environment variable is required");
    process.exit(1);
  }

  const server = new GitHubMCPServer({ token });
  await server.start();
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.error("Shutting down GitHub MCP Server...");
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.error("Shutting down GitHub MCP Server...");
  process.exit(0);
});

// Start the server
main().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});