export function buildOpenApiDocument(version: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Tessivra AI API",
      version,
      description:
        "Organizational Change Impact Intelligence Platform API (Foundation Health & Document Management).",
    },
    servers: [{ url: "/" }],
    paths: {
      "/api/health": {
        get: {
          operationId: "getApiHealth",
          summary: "Check backend API service liveness",
          tags: ["Health"],
          responses: {
            "200": {
              description: "API service is healthy",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ApiHealthResponse" },
                },
              },
            },
          },
        },
      },
      "/api/health/db": {
        get: {
          operationId: "getDatabaseHealth",
          summary: "Verify live PostgreSQL connectivity and pgvector extension",
          tags: ["Health"],
          responses: {
            "200": {
              description: "PostgreSQL and pgvector are ready",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/DatabaseHealthResponse" },
                },
              },
            },
            "503": {
              description: "Database unavailable or pgvector missing",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/DatabaseHealthErrorResponse" },
                },
              },
            },
          },
        },
      },
      "/api/documents": {
        post: {
          operationId: "uploadDocument",
          summary: "Upload a PDF, DOCX, or TXT document securely",
          tags: ["Documents"],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["file"],
                  properties: {
                    file: { type: "string", format: "binary" },
                  },
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Document validated, stored, and recorded",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["document"],
                    properties: {
                      document: { $ref: "#/components/schemas/DocumentMetadata" },
                    },
                  },
                },
              },
            },
            "400": {
              description: "Unsupported file type, invalid filename, or bad file signature",
            },
            "409": { description: "Duplicate document content hash already exists" },
            "413": { description: "File exceeds maximum upload limit (20 MB)" },
          },
        },
        get: {
          operationId: "listDocuments",
          summary: "List uploaded documents",
          tags: ["Documents"],
          responses: {
            "200": {
              description: "Uploaded document metadata list",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["items"],
                    properties: {
                      items: {
                        type: "array",
                        items: { $ref: "#/components/schemas/DocumentMetadata" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/api/documents/{id}": {
        get: {
          operationId: "getDocument",
          summary: "Retrieve metadata for a single document",
          tags: ["Documents"],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": {
              description: "Document metadata",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["document"],
                    properties: {
                      document: { $ref: "#/components/schemas/DocumentMetadata" },
                    },
                  },
                },
              },
            },
            "404": { description: "Document not found" },
          },
        },
        delete: {
          operationId: "deleteDocument",
          summary: "Delete a document and its stored file safely",
          tags: ["Documents"],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": {
              description: "Document deleted",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["deleted", "id"],
                    properties: {
                      deleted: { type: "boolean" },
                      id: { type: "string", format: "uuid" },
                    },
                  },
                },
              },
            },
            "404": { description: "Document not found" },
          },
        },
      },
      "/api/documents/{id}/reparse": {
        post: {
          operationId: "reparseDocument",
          summary: "Queue a manual Docling re-parse attempt for a document",
          tags: ["Documents"],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "202": {
              description: "Re-parse job queued",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["document"],
                    properties: {
                      document: { $ref: "#/components/schemas/DocumentMetadata" },
                    },
                  },
                },
              },
            },
            "404": { description: "Document not found" },
            "409": { description: "Document is archived or already queued/processing" },
          },
        },
      },
      "/api/documents/{id}/extract": {
        post: {
          operationId: "triggerDocumentExtraction",
          summary: "Queue Gemini AI knowledge extraction for a parsed document",
          tags: ["Extraction"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { force: { type: "boolean", default: false } },
                },
              },
            },
          },
          responses: {
            "200": { description: "Existing extraction run reused because sections are unchanged" },
            "202": { description: "Extraction job queued" },
            "404": { description: "Document not found" },
            "409": {
              description: "Document not parsed, extraction already active, or Gemini disabled",
            },
          },
        },
      },
      "/api/documents/{id}/extraction": {
        get: {
          operationId: "getDocumentExtractionStatus",
          summary: "Inspect extraction runs and AI token usage for a specific document",
          tags: ["Extraction"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Document extraction runs and usage telemetry" },
            "404": { description: "Document not found" },
          },
        },
      },
      "/api/extraction/status": {
        get: {
          operationId: "getExtractionStatusAndUsage",
          summary: "Inspect Gemini extraction configuration, runs, and actual vs estimated usage",
          tags: ["Extraction"],
          parameters: [
            {
              name: "documentId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": { description: "Extraction status, runs, and token/cost telemetry" },
          },
        },
      },
      "/api/claims": {
        get: {
          operationId: "listClaims",
          summary: "List extracted claims with verified evidence and review status",
          tags: ["Claims"],
          parameters: [
            {
              name: "documentId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
            {
              name: "reviewStatus",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["proposed", "approved", "rejected"] },
            },
            {
              name: "validationStatus",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["accepted", "flagged", "rejected"] },
            },
            {
              name: "category",
              in: "query",
              required: false,
              schema: { type: "string" },
            },
            {
              name: "includeHistorical",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["true", "false"] },
            },
          ],
          responses: {
            "200": {
              description: "List of extracted claims",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["items"],
                    properties: {
                      items: { type: "array", items: { $ref: "#/components/schemas/ClaimDetail" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/api/claims/rejected": {
        get: {
          operationId: "listRejectedClaimCandidates",
          summary:
            "List isolated AI candidates that failed evidence verification or deterministic quality gates (read-only audit log)",
          tags: ["Claims"],
          parameters: [
            {
              name: "documentId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
            {
              name: "runId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": { description: "List of rejected candidate diagnostics" },
          },
        },
      },
      "/api/claims/{id}": {
        get: {
          operationId: "getClaimById",
          summary: "Retrieve full claim metadata, verified evidence, and review audit decisions",
          tags: ["Claims"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Claim detail" },
            "404": { description: "Claim not found" },
          },
        },
      },
      "/api/claims/{id}/evidence": {
        get: {
          operationId: "getClaimEvidence",
          summary: "Retrieve verified source quotations and preserved Docling anchors for a claim",
          tags: ["Claims"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Verified claim evidence items" },
            "404": { description: "Claim not found" },
          },
        },
      },
      "/api/claims/{id}/approve": {
        post: {
          operationId: "approveClaim",
          summary: "Human approval decision for a proposed or reviewed claim",
          tags: ["Claims"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Claim approved and decision recorded" },
            "404": { description: "Claim not found" },
          },
        },
      },
      "/api/claims/{id}/reject": {
        post: {
          operationId: "rejectClaim",
          summary: "Human rejection decision for a proposed or reviewed claim",
          tags: ["Claims"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Claim rejected and decision recorded" },
            "404": { description: "Claim not found" },
          },
        },
      },
      "/api/documents/logical": {
        get: {
          operationId: "listLogicalDocuments",
          summary: "List logical documents and their linked immutable versions",
          tags: ["Documents"],
          responses: { "200": { description: "Logical document version chains" } },
        },
      },
      "/api/documents/{id}/versions/link": {
        post: {
          operationId: "linkDocumentVersion",
          summary: "Link an existing immutable document as the next version of a previous document",
          tags: ["Documents"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Document linked into logical version chain" },
            "404": { description: "Document or previous version not found" },
            "409": { description: "Version conflict or already linked" },
          },
        },
      },
      "/api/changes/compare": {
        post: {
          operationId: "comparePolicyVersions",
          summary:
            "Queue policy change detection and organizational impact analysis between two document versions",
          tags: ["Changes & Impact"],
          responses: {
            "200": { description: "Existing analysis returned because version runs are unchanged" },
            "202": { description: "Change analysis job queued" },
            "409": { description: "Documents require extraction or analysis already running" },
          },
        },
      },
      "/api/changes": {
        get: {
          operationId: "listChangeAnalyses",
          summary: "List policy change analysis runs with detected changes and impact findings",
          tags: ["Changes & Impact"],
          responses: { "200": { description: "List of policy change analyses" } },
        },
      },
      "/api/changes/{analysisId}": {
        get: {
          operationId: "getChangeAnalysis",
          summary: "Retrieve policy change analysis details, claim diffs, and impact findings",
          tags: ["Changes & Impact"],
          parameters: [
            {
              name: "analysisId",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": { description: "Policy change analysis detail" },
            "404": { description: "Analysis not found" },
          },
        },
      },
      "/api/changes/{analysisId}/findings": {
        get: {
          operationId: "listAnalysisFindings",
          summary:
            "List organizational impact findings for a change analysis with category, severity, directness, document, and status filters",
          tags: ["Changes & Impact"],
          parameters: [
            {
              name: "analysisId",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
            { name: "organizationId", in: "query", required: false, schema: { type: "string" } },
            {
              name: "documentId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
            { name: "impactCategory", in: "query", required: false, schema: { type: "string" } },
            { name: "classification", in: "query", required: false, schema: { type: "string" } },
            {
              name: "relationshipType",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["direct", "indirect", "uncertain"] },
            },
            {
              name: "severity",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["critical", "high", "medium", "low"] },
            },
            {
              name: "reviewStatus",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["proposed", "approved", "rejected"] },
            },
          ],
          responses: { "200": { description: "Impact findings list" } },
        },
      },
      "/api/impact-findings": {
        get: {
          operationId: "listAllImpactFindings",
          summary:
            "List organizational impact findings across policy change analyses filtered by document, category, severity, relationship directness, and review status",
          tags: ["Changes & Impact"],
          parameters: [
            { name: "organizationId", in: "query", required: false, schema: { type: "string" } },
            {
              name: "analysisId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
            {
              name: "documentId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
            { name: "impactCategory", in: "query", required: false, schema: { type: "string" } },
            { name: "classification", in: "query", required: false, schema: { type: "string" } },
            {
              name: "relationshipType",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["direct", "indirect", "uncertain"] },
            },
            {
              name: "severity",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["critical", "high", "medium", "low"] },
            },
            {
              name: "reviewStatus",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["proposed", "approved", "rejected"] },
            },
          ],
          responses: { "200": { description: "Filtered impact findings" } },
        },
      },
      "/api/impact-findings/{findingId}/approve": {
        post: {
          operationId: "approveImpactFinding",
          summary:
            "Approve an organizational impact finding with optimistic version lock, idempotencyKey retry safety, and append-only audit snapshot",
          tags: ["Changes & Impact"],
          parameters: [
            {
              name: "findingId",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": { description: "Finding approved and audit decision recorded" },
            "404": { description: "Impact finding not found" },
            "409": { description: "Concurrent version conflict or duplicate transition" },
          },
        },
      },
      "/api/impact-findings/{findingId}/reject": {
        post: {
          operationId: "rejectImpactFinding",
          summary:
            "Reject an organizational impact finding with optimistic version lock, idempotencyKey retry safety, and append-only audit snapshot",
          tags: ["Changes & Impact"],
          parameters: [
            {
              name: "findingId",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": { description: "Finding rejected and audit decision recorded" },
            "404": { description: "Impact finding not found" },
            "409": { description: "Concurrent version conflict or duplicate transition" },
          },
        },
      },
      "/api/impact-findings/{findingId}/decisions": {
        get: {
          operationId: "getImpactFindingDecisions",
          summary: "Retrieve append-only human review decision history for an impact finding",
          tags: ["Changes & Impact"],
          parameters: [
            {
              name: "findingId",
              in: "path",
              required: true,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": { description: "Impact finding review audit history" },
            "404": { description: "Impact finding not found" },
          },
        },
      },
      "/api/knowledge/entities": {
        get: {
          operationId: "listKnowledgeEntities",
          summary: "List resolved organizational entities with canonical names and aliases",
          tags: ["Knowledge"],
          responses: { "200": { description: "Resolved organizational entities" } },
        },
      },
      "/api/knowledge/entities/{id}": {
        get: {
          operationId: "getKnowledgeEntityById",
          summary: "Retrieve a canonical entity and its evidence-backed relationships",
          tags: ["Knowledge"],
          responses: { "200": { description: "Entity detail and relationships" } },
        },
      },
      "/api/knowledge/relationships": {
        get: {
          operationId: "listKnowledgeRelationships",
          summary:
            "List typed organizational, temporal, supersession, and contradiction relationships",
          tags: ["Knowledge"],
          responses: { "200": { description: "Knowledge relationships with source evidence" } },
        },
      },
      "/api/knowledge/contradictions": {
        get: {
          operationId: "listKnowledgeContradictions",
          summary: "List detected cross-document contradictions with source evidence",
          tags: ["Knowledge"],
          responses: { "200": { description: "Detected contradictions" } },
        },
      },
      "/api/knowledge/supersessions": {
        get: {
          operationId: "listKnowledgeSupersessions",
          summary: "List temporal claim supersession relationships",
          tags: ["Knowledge"],
          responses: { "200": { description: "Superseded claim relationships" } },
        },
      },
      "/api/knowledge/search": {
        get: {
          operationId: "searchOrganizationalKnowledge",
          summary:
            "Hybrid PostgreSQL full-text and pgvector similarity search over grounded claims",
          tags: ["Knowledge"],
          responses: {
            "200": { description: "Hybrid retrieval results with evidence provenance" },
          },
        },
      },
      "/api/knowledge/embeddings/sync": {
        post: {
          operationId: "syncKnowledgeEmbeddings",
          summary: "Idempotently generate missing pgvector embeddings for claims",
          tags: ["Knowledge"],
          responses: { "200": { description: "Embedding sync summary" } },
        },
      },
      "/api/session/context": {
        get: {
          operationId: "getSessionContext",
          summary:
            "Get current authenticated user, active organization, memberships, and RBAC permissions",
          tags: ["Authentication"],
          responses: { "200": { description: "Session context payload" } },
        },
      },
      "/api/integrations/connectors": {
        get: {
          operationId: "listAvailableConnectors",
          summary: "List registered integration connector descriptors and capabilities",
          tags: ["Integrations"],
          responses: { "200": { description: "Available connectors catalog" } },
        },
      },
      "/api/integrations/connections": {
        get: {
          operationId: "listIntegrationConnections",
          summary:
            "List organization-scoped integration connections without exposing secret payloads",
          tags: ["Integrations"],
          responses: { "200": { description: "Organization connections" } },
        },
        post: {
          operationId: "createIntegrationConnection",
          summary:
            "Create an integration connection configuration in the authenticated organization",
          tags: ["Integrations"],
          responses: {
            "201": { description: "Connection created" },
            "400": { description: "Invalid configuration" },
            "403": { description: "Insufficient permissions" },
          },
        },
      },
      "/api/integrations/google-drive/oauth/start": {
        post: {
          operationId: "startGoogleDriveOAuth",
          summary: "Generate Google OAuth authorization URL with single-use state and PKCE",
          tags: ["Integrations"],
          responses: {
            "200": { description: "OAuth authorization URL and state returned" },
            "403": { description: "Insufficient permissions" },
            "503": { description: "Google OAuth credentials not configured" },
          },
        },
      },
      "/api/integrations/google-drive/oauth/callback": {
        get: {
          operationId: "handleGoogleDriveOAuthCallback",
          summary:
            "Validate Google OAuth state, exchange authorization code, and store encrypted tokens",
          tags: ["Integrations"],
          responses: {
            "200": { description: "OAuth connected (JSON format)" },
            "302": { description: "Redirect back to Integrations UI" },
            "403": { description: "Invalid, replayed, or cross-user/cross-org OAuth state" },
          },
        },
      },
      "/api/integrations/google-drive/oauth/exchange": {
        post: {
          operationId: "exchangeGoogleDriveOAuthCode",
          summary: "Exchange authorization code and OAuth state directly via JSON API",
          tags: ["Integrations"],
          responses: {
            "200": { description: "Google Drive connection activated" },
            "403": { description: "Invalid or replayed state" },
          },
        },
      },
      "/api/integrations/google-drive/webhook": {
        post: {
          operationId: "receiveGoogleDriveWebhook",
          summary: "Receive and cryptographically verify Google Drive changes.watch push pings",
          tags: ["Integrations"],
          responses: {
            "200": { description: "Notification verified and incremental sync queued/coalesced" },
            "401": { description: "Invalid channel token" },
            "404": { description: "Unknown watch channel" },
          },
        },
      },
      "/api/integrations/connections/{id}": {
        get: {
          operationId: "getIntegrationConnection",
          summary: "Retrieve connection metadata, recent sync runs, and recent sanitized events",
          tags: ["Integrations"],
          responses: {
            "200": { description: "Connection detail" },
            "404": { description: "Not found" },
          },
        },
      },
      "/api/integrations/connections/{id}/status": {
        get: {
          operationId: "getIntegrationConnectionStatus",
          summary:
            "Retrieve synchronization status, checkpoint cursor state, resource counts, and errors",
          tags: ["Integrations"],
          responses: { "200": { description: "Connection sync health status" } },
        },
      },
      "/api/integrations/connections/{id}/folders": {
        get: {
          operationId: "listGoogleDriveFolders",
          summary: "Browse paginated Google Drive folders accessible to the connected account",
          tags: ["Integrations"],
          responses: { "200": { description: "Paginated Google Drive folders" } },
        },
        put: {
          operationId: "updateGoogleDriveFolders",
          summary:
            "Validate and persist selected Google Drive folder IDs for synchronization scope",
          tags: ["Integrations"],
          responses: { "200": { description: "Selected folders updated" } },
        },
      },
      "/api/integrations/connections/{id}/watch": {
        post: {
          operationId: "registerGoogleDriveWatchChannel",
          summary: "Register or renew a Google Drive changes.watch push notification channel",
          tags: ["Integrations"],
          responses: { "200": { description: "Watch channel registered" } },
        },
      },
      "/api/integrations/connections/{id}/disconnect": {
        post: {
          operationId: "disconnectIntegrationConnection",
          summary: "Disconnect integration, revoke encrypted credentials, and cancel pending syncs",
          tags: ["Integrations"],
          responses: { "200": { description: "Connection disconnected" } },
        },
      },
      "/api/integrations/connections/{id}/sync": {
        post: {
          operationId: "triggerIntegrationSync",
          summary: "Enqueue an authorized integration validation or sync job via pg-boss",
          tags: ["Integrations"],
          responses: {
            "202": { description: "Sync run queued" },
            "409": { description: "Concurrent sync or M1 pending" },
          },
        },
      },
      "/api/org-intelligence/dashboard": {
        get: {
          operationId: "getOrgIntelligenceDashboard",
          summary:
            "Retrieve organization-scoped knowledge, relationship, governance, and resolution counts",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Dashboard summary counts" } },
        },
      },
      "/api/org-intelligence/entities": {
        get: {
          operationId: "listOrgEntities",
          summary: "List and search organizational entities by type or query",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Paginated organizational entities" } },
        },
        post: {
          operationId: "createOrgEntity",
          summary: "Create an organizational entity with optional aliases and evidence references",
          tags: ["Organizational Intelligence"],
          responses: { "201": { description: "Created entity and aliases" } },
        },
      },
      "/api/org-intelligence/entities/{id}": {
        get: {
          operationId: "getOrgEntityDetail",
          summary: "Retrieve entity detail with aliases, ownership, and typed relationships",
          tags: ["Organizational Intelligence"],
          responses: {
            "200": { description: "Entity detail record" },
            "404": { description: "Entity not found" },
          },
        },
        patch: {
          operationId: "updateOrgEntity",
          summary: "Update entity metadata, verification status, or temporal validity",
          tags: ["Organizational Intelligence"],
          responses: {
            "200": { description: "Updated entity" },
            "404": { description: "Entity not found" },
          },
        },
      },
      "/api/org-intelligence/entities/{id}/dependencies": {
        get: {
          operationId: "discoverOrgEntityDependencies",
          summary:
            "Run bounded BFS organizational dependency traversal with cycle detection and evidence paths",
          tags: ["Organizational Intelligence"],
          responses: {
            "200": { description: "Dependency traversal paths and confidence propagation" },
            "404": { description: "Entity not found" },
          },
        },
      },
      "/api/org-intelligence/relationships": {
        post: {
          operationId: "createOrgRelationship",
          summary: "Create a typed organizational relationship between two entities",
          tags: ["Organizational Intelligence"],
          responses: { "201": { description: "Created relationship" } },
        },
      },
      "/api/org-intelligence/relationships/{id}/review": {
        post: {
          operationId: "reviewOrgRelationship",
          summary: "Approve, reject, supersede, or correct a relationship with append-only audit",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Updated relationship and audit event" } },
        },
      },
      "/api/org-intelligence/relationships/{id}/audit": {
        get: {
          operationId: "listOrgRelationshipAudit",
          summary: "Retrieve append-only review audit history for a relationship",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Relationship review audit events" } },
        },
      },
      "/api/org-intelligence/resolution/scan": {
        post: {
          operationId: "scanEntityResolutionCandidates",
          summary: "Scan organizational entities for duplicate merge candidates for human review",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Candidate scan summary" } },
        },
      },
      "/api/org-intelligence/resolution/candidates": {
        get: {
          operationId: "listEntityResolutionCandidates",
          summary: "List duplicate entity resolution candidates",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Resolution candidates" } },
        },
      },
      "/api/org-intelligence/resolution/candidates/{id}/review": {
        post: {
          operationId: "reviewEntityResolutionCandidate",
          summary:
            "Approve (non-destructive alias link) or reject a duplicate entity resolution candidate",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Reviewed resolution candidate" } },
        },
      },
      "/api/org-intelligence/governance/scan": {
        post: {
          operationId: "scanGovernanceFindings",
          summary: "Run deterministic organizational governance checks and persist findings",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Governance scan summary" } },
        },
      },
      "/api/org-intelligence/governance/findings": {
        get: {
          operationId: "listGovernanceFindings",
          summary: "List organizational governance findings filtered by type or status",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Governance findings" } },
        },
      },
      "/api/org-intelligence/governance/findings/{id}/review": {
        post: {
          operationId: "reviewGovernanceFinding",
          summary: "Acknowledge, resolve, or dismiss a governance finding",
          tags: ["Organizational Intelligence"],
          responses: { "200": { description: "Updated governance finding" } },
        },
      },
      "/api/remediation/skills": {
        get: {
          operationId: "listRemediationSkills",
          summary: "List declarative built-in remediation skills and versions",
          tags: ["Remediation"],
          responses: { "200": { description: "Built-in skills registry" } },
        },
      },
      "/api/remediation/proposals": {
        get: {
          operationId: "listRemediationProposals",
          summary: "List tenant-scoped remediation proposals",
          tags: ["Remediation"],
          responses: { "200": { description: "Proposals list" } },
        },
        post: {
          operationId: "requestRemediationProposal",
          summary: "Enqueue remediation proposal generation for an eligible impact finding",
          tags: ["Remediation"],
          responses: {
            "202": { description: "Proposal queued" },
            "400": { description: "Invalid skill or finding classification mismatch" },
          },
        },
      },
      "/api/remediation/proposals/{id}": {
        get: {
          operationId: "getRemediationProposalDetail",
          summary: "Retrieve proposal detail, validation checks, approvals, and audit events",
          tags: ["Remediation"],
          responses: {
            "200": { description: "Proposal detail" },
            "404": { description: "Proposal not found" },
          },
        },
      },
      "/api/remediation/proposals/{id}/approve": {
        post: {
          operationId: "approveRemediationProposal",
          summary: "Hash-bound human approval of a validated remediation proposal",
          tags: ["Remediation"],
          responses: {
            "200": { description: "Proposal approved" },
            "403": { description: "Self-approval forbidden" },
            "409": { description: "Hash mismatch, stale, or not approvable" },
          },
        },
      },
      "/api/remediation/proposals/{id}/reject": {
        post: {
          operationId: "rejectRemediationProposal",
          summary: "Reject a remediation proposal with a required reason",
          tags: ["Remediation"],
          responses: { "200": { description: "Proposal rejected" } },
        },
      },
      "/api/remediation/proposals/{id}/mark-applied": {
        post: {
          operationId: "markRemediationProposalApplied",
          summary: "Record manual application of an approved proposal",
          tags: ["Remediation"],
          responses: { "200": { description: "Marked manually applied" } },
        },
      },
      "/api/executions": {
        get: {
          operationId: "listExecutions",
          summary: "List governed execution records for the active organization",
          tags: ["Executions"],
          parameters: [
            {
              name: "proposalId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
            {
              name: "status",
              in: "query",
              required: false,
              schema: { $ref: "#/components/schemas/ExecutionStatus" },
            },
          ],
          responses: {
            "200": {
              description: "List of governed execution records",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["items"],
                    properties: {
                      items: {
                        type: "array",
                        items: { $ref: "#/components/schemas/RemediationExecution" },
                      },
                    },
                  },
                },
              },
            },
            "401": { description: "Authentication required" },
            "403": { description: "Missing execution.read permission" },
          },
        },
        post: {
          operationId: "createExecution",
          summary:
            "Request governed GitHub draft pull request execution for an approved remediation proposal",
          tags: ["Executions"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateExecutionRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Reused existing execution matching organization idempotency key",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["execution", "reused"],
                    properties: {
                      execution: { $ref: "#/components/schemas/RemediationExecution" },
                      reused: { type: "boolean", const: true },
                    },
                  },
                },
              },
            },
            "202": {
              description: "Execution snapshot committed and queued for draft PR creation",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["execution", "reused"],
                    properties: {
                      execution: { $ref: "#/components/schemas/RemediationExecution" },
                      reused: { type: "boolean", const: false },
                    },
                  },
                },
              },
            },
            "400": {
              description:
                "Validation failure (missing confirmDraftPullRequest: true, unsupported skill, or forbidden target file path)",
            },
            "401": { description: "Authentication required" },
            "403": {
              description: "Missing execution.run permission or repository not authorized",
            },
            "404": { description: "Proposal not found" },
            "409": {
              description:
                "Proposal not approved, hash mismatch, missing approval, GitHub not connected, or target content mismatch",
            },
          },
        },
      },
      "/api/executions/{id}": {
        get: {
          operationId: "getExecutionDetail",
          summary: "Retrieve execution record, artifacts, and append-only audit events",
          tags: ["Executions"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Execution detail with artifacts and events",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["execution", "artifacts", "events"],
                    properties: {
                      execution: { $ref: "#/components/schemas/RemediationExecution" },
                      artifacts: { type: "array", items: { type: "object" } },
                      events: { type: "array", items: { type: "object" } },
                    },
                  },
                },
              },
            },
            "401": { description: "Authentication required" },
            "403": { description: "Missing execution.read permission" },
            "404": { description: "Execution not found" },
          },
        },
      },
      "/api/executions/{id}/events": {
        get: {
          operationId: "listExecutionEvents",
          summary: "Retrieve append-only audit events for an execution",
          tags: ["Executions"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": {
              description: "Append-only execution audit events",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["events"],
                    properties: { events: { type: "array", items: { type: "object" } } },
                  },
                },
              },
            },
            "404": { description: "Execution not found" },
          },
        },
      },
      "/api/executions/{id}/retry": {
        post: {
          operationId: "retryExecution",
          summary: "Re-queue a failed or needs_review execution for safe reconciliation",
          tags: ["Executions"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "202": {
              description: "Execution transitioned to queued and re-enqueued after commit",
            },
            "403": { description: "Missing execution.run permission" },
            "404": { description: "Execution not found" },
            "409": { description: "Execution is not in failed or needs_review status" },
          },
        },
      },
      "/api/executions/{id}/cancel": {
        post: {
          operationId: "cancelExecution",
          summary: "Cancel a non-terminal execution",
          tags: ["Executions"],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          ],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { reason: { type: "string", minLength: 1, maxLength: 500 } },
                },
              },
            },
          },
          responses: {
            "200": { description: "Execution cancelled" },
            "403": { description: "Missing execution.run permission" },
            "404": { description: "Execution not found" },
            "409": { description: "Invalid transition from terminal status" },
          },
        },
      },
      "/api/openapi.json": {
        get: {
          operationId: "getOpenApiSpec",
          summary: "Retrieve OpenAPI 3.1 specification document",
          tags: ["Docs"],
          responses: {
            "200": {
              description: "OpenAPI 3.1 JSON specification",
            },
          },
        },
      },
    },
    components: {
      schemas: {
        ApiHealthResponse: {
          type: "object",
          required: ["status", "service", "version", "timestamp", "uptimeSeconds"],
          properties: {
            status: { type: "string", enum: ["ok"] },
            service: { type: "string" },
            version: { type: "string" },
            timestamp: { type: "string", format: "date-time" },
            uptimeSeconds: { type: "number" },
          },
        },
        DatabaseHealthResponse: {
          type: "object",
          required: ["status", "database", "latencyMs", "pgvector", "timestamp"],
          properties: {
            status: { type: "string", enum: ["ok", "degraded"] },
            database: { type: "string", enum: ["connected"] },
            latencyMs: { type: "number" },
            pgvector: {
              type: "object",
              required: ["installed", "version"],
              properties: {
                installed: { type: "boolean" },
                version: { type: ["string", "null"] },
              },
            },
            timestamp: { type: "string", format: "date-time" },
          },
        },
        DatabaseHealthErrorResponse: {
          type: "object",
          required: ["status", "database", "timestamp", "error"],
          properties: {
            status: { type: "string", enum: ["error", "degraded"] },
            database: { type: "string", enum: ["unavailable", "connected"] },
            timestamp: { type: "string", format: "date-time" },
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string" },
                message: { type: "string" },
              },
            },
          },
        },
        DocumentMetadata: {
          type: "object",
          required: [
            "id",
            "filename",
            "mimeType",
            "sizeBytes",
            "contentHash",
            "status",
            "createdAt",
            "updatedAt",
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            filename: { type: "string" },
            mimeType: {
              type: "string",
              enum: [
                "application/pdf",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "application/msword",
                "text/plain",
                "text/csv",
              ],
            },
            sizeBytes: { type: "integer" },
            contentHash: { type: "string" },
            status: {
              type: "string",
              enum: ["uploaded", "queued", "processing", "parsed", "failed", "archived"],
            },
            parseGeneration: { type: "integer" },
            activeParseAttemptId: { type: ["string", "null"], format: "uuid" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        ExecutionStatus: {
          type: "string",
          enum: [
            "requested",
            "validating",
            "queued",
            "creating_branch",
            "creating_commit",
            "creating_pull_request",
            "completed",
            "failed",
            "needs_review",
            "cancelled",
          ],
        },
        CreateExecutionRequest: {
          type: "object",
          required: [
            "proposalId",
            "expectedContentHash",
            "repositoryOwner",
            "repositoryName",
            "targetBranch",
            "targetFilePath",
            "confirmDraftPullRequest",
          ],
          properties: {
            proposalId: { type: "string", format: "uuid" },
            expectedContentHash: { type: "string", pattern: "^[0-9a-f]{64}$" },
            repositoryOwner: { type: "string", minLength: 1, maxLength: 100 },
            repositoryName: { type: "string", minLength: 1, maxLength: 100 },
            targetBranch: { type: "string", minLength: 1, maxLength: 200 },
            targetFilePath: { type: "string", minLength: 1, maxLength: 500 },
            confirmDraftPullRequest: { type: "boolean", const: true },
          },
        },
        RemediationExecution: {
          type: "object",
          required: [
            "id",
            "organizationId",
            "proposalId",
            "approvalId",
            "executionType",
            "executionStatus",
            "idempotencyKey",
            "snapshotHash",
            "approvedContentHash",
            "repositoryOwner",
            "repositoryName",
            "targetBranch",
            "targetFilePath",
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            organizationId: { type: "string" },
            proposalId: { type: "string", format: "uuid" },
            approvalId: { type: "string", format: "uuid" },
            executionType: { type: "string", enum: ["create_github_pull_request"] },
            executionStatus: { $ref: "#/components/schemas/ExecutionStatus" },
            idempotencyKey: { type: "string" },
            snapshotHash: { type: "string" },
            approvedContentHash: { type: "string" },
            repositoryOwner: { type: "string" },
            repositoryName: { type: "string" },
            githubInstallationId: { type: "string" },
            targetBranch: { type: "string" },
            targetFilePath: { type: "string" },
            githubBranch: { type: ["string", "null"] },
            githubCommitSha: { type: ["string", "null"] },
            githubPullRequestNumber: { type: ["integer", "null"] },
            githubPullRequestUrl: { type: ["string", "null"] },
            failureCode: { type: ["string", "null"] },
            failureMessage: { type: ["string", "null"] },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        ClaimDetail: {
          type: "object",
          required: [
            "id",
            "documentId",
            "documentFilename",
            "category",
            "claimStatement",
            "subject",
            "predicate",
            "objectValue",
            "conditions",
            "reviewStatus",
            "evidence",
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            documentId: { type: "string", format: "uuid" },
            documentFilename: { type: "string" },
            category: { type: "string" },
            claimStatement: { type: "string" },
            subject: { type: "string" },
            predicate: { type: "string" },
            objectValue: { type: "string" },
            conditions: { type: "array", items: { type: "string" } },
            applicabilityScope: { type: ["string", "null"] },
            effectiveDate: { type: ["string", "null"] },
            deadlineOrDuration: { type: ["string", "null"] },
            sourceSection: { type: ["string", "null"] },
            sourcePage: { type: ["integer", "null"] },
            amendmentDetails: { type: ["object", "null"] },
            validationStatus: { type: "string", enum: ["accepted", "flagged", "rejected"] },
            validationIssues: { type: "array", items: { type: "string" } },
            confidence: { type: ["number", "null"] },
            reviewStatus: { type: "string", enum: ["proposed", "approved", "rejected"] },
            reviewedBy: { type: ["string", "null"] },
            reviewedAt: { type: ["string", "null"], format: "date-time" },
            evidence: { type: "array", items: { type: "object" } },
          },
        },
      },
    },
  } as const;
}
