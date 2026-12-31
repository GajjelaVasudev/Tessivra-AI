import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { FileText, GitBranch, RefreshCw, Sparkles, Trash2, UploadCloud } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  deleteDocumentById,
  getDocumentById,
  linkDocumentVersion,
  listDocuments,
  reparseDocumentById,
  triggerDocumentExtraction,
  uploadDocumentWithProgress,
  type DocumentDetail,
  type DocumentItem,
  type DocumentSectionItem,
} from "@/lib/api";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTENSIONS = [".pdf", ".docx", ".doc", ".txt", ".csv"];
const POLL_INTERVAL_MS = 2000;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatMimeLabel(mimeType: string): string {
  if (mimeType === "application/pdf") return "PDF";
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return "DOCX";
  }
  if (mimeType === "application/msword") return "DOC";
  if (mimeType === "text/plain") return "TXT";
  if (mimeType === "text/csv") return "CSV";
  return mimeType;
}

function statusBadgeVariant(status: string) {
  if (status === "parsed") return "success" as const;
  if (status === "queued" || status === "processing") return "warning" as const;
  if (status === "failed") return "destructive" as const;
  return "secondary" as const;
}

function formatEvidenceReference(section: DocumentSectionItem): string {
  if (section.anchor.kind === "pdf_bbox") {
    const bbox = section.anchor.bbox;
    if (bbox) {
      return `Page ${String(section.anchor.pageNo)} · bbox [${bbox.l.toFixed(0)}, ${bbox.b.toFixed(0)}, ${bbox.r.toFixed(0)}, ${bbox.t.toFixed(0)}]`;
    }
    return `Page ${String(section.anchor.pageNo)}`;
  }

  const path = section.anchor.sectionPath.join(" > ");
  return path ? `Section · ${path}` : `Node · ${section.anchor.itemType}`;
}

export function DocumentsPage({
  initialDocumentId,
}: {
  initialDocumentId?: string | null;
} = {}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<DocumentDetail | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [reparsingId, setReparsingId] = useState<string | null>(null);
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [linkPreviousId, setLinkPreviousId] = useState<string>("");
  const [linkingVersion, setLinkingVersion] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadList = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) {
      setLoadingList(true);
    }
    try {
      const items = await listDocuments(signal);
      if (!signal?.aborted) {
        setDocuments(items);
        setErrorMessage(null);
      }
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setErrorMessage(err instanceof Error ? err.message : "Unable to load documents");
      }
    } finally {
      if (!signal?.aborted && !silent) {
        setLoadingList(false);
      }
    }
  }, []);

  const refreshDetail = useCallback(async (id: string, signal?: AbortSignal, silent = false) => {
    if (!silent) {
      setLoadingDetail(true);
    }
    try {
      const detail = await getDocumentById(id, signal);
      if (!signal?.aborted) {
        setSelectedDoc(detail);
      }
    } catch (err: unknown) {
      if (!signal?.aborted && !silent) {
        setErrorMessage(err instanceof Error ? err.message : "Unable to load document details");
      }
    } finally {
      if (!signal?.aborted && !silent) {
        setLoadingDetail(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadList]);

  useEffect(() => {
    if (!initialDocumentId) return;
    const controller = new AbortController();
    void refreshDetail(initialDocumentId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [initialDocumentId, refreshDetail]);

  const hasActiveJobs = useMemo(
    () =>
      documents.some((doc) => doc.status === "queued" || doc.status === "processing") ||
      selectedDoc?.status === "queued" ||
      selectedDoc?.status === "processing",
    [documents, selectedDoc],
  );

  useEffect(() => {
    if (!hasActiveJobs) {
      return;
    }

    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadList(controller.signal, true);
      if (selectedDoc) {
        void refreshDetail(selectedDoc.id, controller.signal, true);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [hasActiveJobs, loadList, refreshDetail, selectedDoc]);

  const handleFileUpload = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);

    const lower = file.name.toLowerCase();
    const hasAllowedExt = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!hasAllowedExt) {
      setErrorMessage("Unsupported file type. Please select a PDF, DOCX, DOC, TXT, or CSV file.");
      return;
    }

    if (file.size === 0) {
      setErrorMessage("Cannot upload an empty file.");
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMessage("File exceeds the 20 MB maximum upload limit.");
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    try {
      const uploaded = await uploadDocumentWithProgress(file, setUploadProgress);
      setDocuments((prev) => [uploaded, ...prev]);
      setStatusMessage(`Uploaded "${uploaded.filename}" and queued Docling parsing.`);
      await refreshDetail(uploaded.id);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleSelectDocument = async (id: string) => {
    setErrorMessage(null);
    setLinkPreviousId("");
    await refreshDetail(id);
  };

  const handleLinkAsNextVersion = async () => {
    if (!selectedDoc || !linkPreviousId) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setLinkingVersion(true);
    try {
      const updatedDetail = await linkDocumentVersion(selectedDoc.id, linkPreviousId);
      setSelectedDoc(updatedDetail);
      await loadList(undefined, true);
      setLinkPreviousId("");
      setStatusMessage(
        `Linked "${updatedDetail.filename}" as version v${String(updatedDetail.versionNumber)}.`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to link document version");
    } finally {
      setLinkingVersion(false);
    }
  };

  const handleReparse = async (id: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setReparsingId(id);
    try {
      const updated = await reparseDocumentById(id);
      setDocuments((prev) => prev.map((doc) => (doc.id === id ? updated : doc)));
      await refreshDetail(id, undefined, true);
      setStatusMessage(`Queued re-parse for "${updated.filename}".`);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to queue document re-parse");
    } finally {
      setReparsingId(null);
    }
  };

  const handleExtractClaims = async (id: string, filename: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setExtractingId(id);
    try {
      const result = await triggerDocumentExtraction(id, true);
      setStatusMessage(
        result.skipped
          ? `Claims already extracted for "${filename}" (generation #${String(result.run.jobGeneration)}).`
          : `Queued Gemini claim extraction (${result.run.aiMode} mode) for "${filename}".`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to queue claim extraction");
    } finally {
      setExtractingId(null);
    }
  };

  const handleDeleteDocument = async (id: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setDeletingId(id);
    try {
      await deleteDocumentById(id);
      setDocuments((prev) => prev.filter((item) => item.id !== id));
      if (selectedDoc?.id === id) {
        setSelectedDoc(null);
      }
      setStatusMessage("Document removed cleanly.");
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to delete document");
    } finally {
      setDeletingId(null);
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const droppedFile = event.dataTransfer.files[0];
    if (droppedFile) {
      void handleFileUpload(droppedFile);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Documents</h2>
        <p className="text-sm text-muted-foreground">
          Upload and parse organizational policies, SOPs, and tabular/text documents (PDF, DOCX,
          DOC, TXT, CSV up to 20 MB).
        </p>
      </div>

      <Card>
        <CardContent className="p-5">
          <div
            data-testid="upload-dropzone"
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => {
              setDragActive(false);
            }}
            onDrop={onDrop}
            className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors ${
              dragActive ? "border-primary bg-primary/5" : "border-border bg-muted/30"
            }`}
          >
            <UploadCloud className="mb-3 h-8 w-8 text-primary" />
            <p className="text-sm font-medium">Drag and drop a policy or SOP document here</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Supported formats: PDF, DOCX, DOC, TXT, CSV &middot; Max 20 MB
            </p>
            <input
              ref={fileInputRef}
              data-testid="file-input"
              type="file"
              accept=".pdf,.docx,.doc,.txt,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword,text/plain,text/csv"
              className="hidden"
              onChange={(event) => {
                const chosen = event.target.files?.[0];
                if (chosen) {
                  void handleFileUpload(chosen);
                }
              }}
            />
            <Button
              className="mt-4"
              disabled={uploading}
              onClick={() => {
                fileInputRef.current?.click();
              }}
            >
              {uploading ? `Uploading (${String(uploadProgress)}%)...` : "Select Document"}
            </Button>

            {uploading && (
              <div className="mt-4 w-full max-w-xs" aria-label="Upload progress">
                <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${String(uploadProgress)}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {errorMessage && (
            <p
              className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
              role="alert"
            >
              {errorMessage}
            </p>
          )}
          {statusMessage && (
            <p className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
              {statusMessage}
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Uploaded Documents</CardTitle>
            <CardDescription>
              Stored documents and Docling parsing status in PostgreSQL.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loadingList ? (
              <p className="text-sm text-muted-foreground">Loading documents...</p>
            ) : documents.length === 0 ? (
              <p className="text-sm text-muted-foreground">No documents uploaded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="pb-2 font-medium">Filename</th>
                      <th className="pb-2 font-medium">Type</th>
                      <th className="pb-2 font-medium">Size</th>
                      <th className="pb-2 font-medium">Uploaded</th>
                      <th className="pb-2 font-medium">Status</th>
                      <th className="pb-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {documents.map((doc) => {
                      const isBusy = doc.status === "queued" || doc.status === "processing";
                      return (
                        <tr
                          key={doc.id}
                          className={selectedDoc?.id === doc.id ? "bg-muted/50" : undefined}
                        >
                          <td className="py-2.5 pr-3 font-medium">
                            <button
                              type="button"
                              className="inline-flex items-center gap-1.5 text-left hover:text-primary hover:underline"
                              onClick={() => {
                                void handleSelectDocument(doc.id);
                              }}
                            >
                              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                              <span className="truncate">{doc.filename}</span>
                              {doc.logicalDocumentId && (
                                <Badge variant="secondary">v{String(doc.versionNumber)}</Badge>
                              )}
                            </button>
                          </td>
                          <td className="py-2.5 pr-3 text-xs">{formatMimeLabel(doc.mimeType)}</td>
                          <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                            {formatBytes(doc.sizeBytes)}
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                            {new Date(doc.createdAt).toLocaleDateString()}
                          </td>
                          <td className="py-2.5 pr-3">
                            <Badge variant={statusBadgeVariant(doc.status)}>{doc.status}</Badge>
                          </td>
                          <td className="space-x-2 py-2.5 text-right whitespace-nowrap">
                            {doc.status === "parsed" && (
                              <Button
                                variant="outline"
                                className="px-2.5 py-1 text-xs"
                                disabled={extractingId === doc.id}
                                aria-label={`Extract claims ${doc.filename}`}
                                onClick={() => {
                                  void handleExtractClaims(doc.id, doc.filename);
                                }}
                              >
                                <Sparkles className="h-3.5 w-3.5" />
                                {extractingId === doc.id ? "Queueing..." : "Extract Claims"}
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              className="px-2.5 py-1 text-xs"
                              disabled={isBusy || reparsingId === doc.id}
                              aria-label={`Re-parse ${doc.filename}`}
                              onClick={() => {
                                void handleReparse(doc.id);
                              }}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              {reparsingId === doc.id ? "Queueing..." : "Re-parse"}
                            </Button>
                            <Button
                              variant="outline"
                              className="px-2.5 py-1 text-xs"
                              disabled={deletingId === doc.id}
                              aria-label={`Delete ${doc.filename}`}
                              onClick={() => {
                                void handleDeleteDocument(doc.id);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {deletingId === doc.id ? "Deleting..." : "Delete"}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Document Detail</CardTitle>
            <CardDescription>
              Inspect metadata, parsing status, and extracted evidence sections.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {loadingDetail ? (
              <p className="text-muted-foreground">Loading document detail...</p>
            ) : !selectedDoc ? (
              <p className="text-muted-foreground">No document selected.</p>
            ) : (
              <>
                <dl className="space-y-2.5">
                  <div>
                    <dt className="text-xs text-muted-foreground">Filename</dt>
                    <dd className="break-words font-medium">{selectedDoc.filename}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <dt className="text-xs text-muted-foreground">Parse Status</dt>
                      <dd className="mt-0.5">
                        <Badge variant={statusBadgeVariant(selectedDoc.status)}>
                          {selectedDoc.status}
                        </Badge>
                      </dd>
                    </div>
                    <div className="text-right">
                      <dt className="text-xs text-muted-foreground">Generation</dt>
                      <dd className="font-mono text-xs">#{String(selectedDoc.parseGeneration)}</dd>
                    </div>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Document ID</dt>
                    <dd className="break-all font-mono text-xs">{selectedDoc.id}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">MIME Type &middot; Size</dt>
                    <dd className="text-xs">
                      <span className="font-mono">{selectedDoc.mimeType}</span> &middot;{" "}
                      {formatBytes(selectedDoc.sizeBytes)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">SHA-256 Content Hash</dt>
                    <dd className="break-all font-mono text-xs">{selectedDoc.contentHash}</dd>
                  </div>
                  {selectedDoc.publishedParseAttempt && (
                    <div>
                      <dt className="text-xs text-muted-foreground">Published Parse Metadata</dt>
                      <dd className="text-xs">
                        {selectedDoc.publishedParseAttempt.parserVersion ?? "docling"} &middot;{" "}
                        {selectedDoc.publishedParseAttempt.pageCount !== null
                          ? `${String(selectedDoc.publishedParseAttempt.pageCount)} page(s) · `
                          : ""}
                        {selectedDoc.publishedParseAttempt.pageCoverage
                          ? `${String(selectedDoc.publishedParseAttempt.pageCoverage.parsedPages.length)}/${String(selectedDoc.publishedParseAttempt.pageCoverage.totalPages)} pages covered · `
                          : ""}
                        {String(selectedDoc.sections.length)} section(s)
                      </dd>
                    </div>
                  )}
                </dl>

                {selectedDoc.publishedParseAttempt?.doclingStatus === "partial_success" && (
                  <p
                    role="status"
                    className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
                  >
                    Partial parse:{" "}
                    {selectedDoc.publishedParseAttempt.pageCoverage?.failedPages.length
                      ? `missing or unparsed PDF page(s): ${selectedDoc.publishedParseAttempt.pageCoverage.failedPages.join(", ")}.`
                      : "one or more pages could not be completely parsed."}
                  </p>
                )}

                {selectedDoc.latestParseAttempt?.executionStatus === "failed" &&
                  selectedDoc.latestParseAttempt.errorMessage && (
                    <div
                      role="alert"
                      className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                    >
                      <p className="font-medium">
                        Parse failed ({selectedDoc.latestParseAttempt.errorCode ?? "ERROR"})
                      </p>
                      <p className="mt-0.5">{selectedDoc.latestParseAttempt.errorMessage}</p>
                    </div>
                  )}

                {selectedDoc.status === "failed" && selectedDoc.sections.length > 0 && (
                  <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Showing previously published sections (generation #
                    {String(selectedDoc.publishedParseAttempt?.jobGeneration ?? "?")}) preserved
                    across the failed re-parse attempt.
                  </p>
                )}

                <div className="border-t border-border pt-3">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <GitBranch className="h-3.5 w-3.5" />
                    Version History ({String(selectedDoc.versions?.length ?? 1)})
                  </h3>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {(selectedDoc.versions ?? []).map((ver, index, list) => {
                      const isLatestVersion = index === list.length - 1;
                      return (
                        <li
                          key={ver.id}
                          className={`flex items-center justify-between gap-2 rounded px-2 py-1 ${
                            ver.id === selectedDoc.id
                              ? "bg-muted font-medium"
                              : "text-muted-foreground"
                          }`}
                        >
                          <span className="truncate">
                            v{String(ver.versionNumber)} · {ver.filename}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
                            <span>{isLatestVersion ? "current" : "historical"}</span>
                            <span>·</span>
                            <span>{ver.status}</span>
                          </span>
                        </li>
                      );
                    })}
                  </ul>

                  {!selectedDoc.logicalDocumentId && documents.length > 1 && (
                    <div className="mt-2.5 flex flex-col gap-2">
                      <label className="text-xs text-muted-foreground" htmlFor="link-prev-select">
                        Link as newer version of existing document:
                      </label>
                      <div className="flex items-center gap-2">
                        <select
                          id="link-prev-select"
                          value={linkPreviousId}
                          onChange={(event) => {
                            setLinkPreviousId(event.target.value);
                          }}
                          className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
                        >
                          <option value="">Select previous version...</option>
                          {documents
                            .filter((d) => d.id !== selectedDoc.id)
                            .map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.filename} (v{String(d.versionNumber)})
                              </option>
                            ))}
                        </select>
                        <Button
                          variant="outline"
                          className="shrink-0 px-2.5 py-1 text-xs"
                          disabled={!linkPreviousId || linkingVersion}
                          onClick={() => {
                            void handleLinkAsNextVersion();
                          }}
                        >
                          {linkingVersion ? "Linking..." : "Link"}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="border-t border-border pt-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Extracted Sections ({String(selectedDoc.sections.length)})
                  </h3>
                  {selectedDoc.sections.length === 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {selectedDoc.status === "queued" || selectedDoc.status === "processing"
                        ? "Parsing in progress..."
                        : "No normalized sections available yet."}
                    </p>
                  ) : (
                    <ul className="mt-2 max-h-96 space-y-2.5 overflow-y-auto pr-1">
                      {selectedDoc.sections.map((section) => (
                        <li
                          key={section.id}
                          className="rounded-md border border-border bg-muted/20 p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold text-foreground">{section.heading}</span>
                            <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-secondary-foreground">
                              {formatEvidenceReference(section)}
                            </span>
                          </div>
                          <p className="mt-1.5 whitespace-pre-wrap text-muted-foreground">
                            {section.content}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
