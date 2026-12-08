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
