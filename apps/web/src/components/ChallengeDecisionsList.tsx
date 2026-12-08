import { CompletionBadge } from "@/components/CompletionBadge";
import React, { useEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { DataTable } from "primereact/datatable";
import { Column } from "primereact/column";
import decisionService from "../services/decision";
import type { SubmissionWithMember } from "../types/decision";
import challengeService from "@/services/challenge";
import { getDecisionGenerationMethodLabel } from "@/constants";
import ExportDialog from "./ExportDialog";
import { useAuth } from "@/context/AuthContext";

// Extended type to include processingStatus which is returned from the API
type SubmissionWithProcessingStatus = SubmissionWithMember & {
  processingStatus?: string;
  profile?: {
    shopName?: string;
    studentId?: string;
  };
  ledger?: {
    metrics?: Record<string, unknown>;
  };
  generation?: {
    method?: string;
  };
};

interface ScenarioSubmissionsListProps {
  challengeId: string;
  closed: boolean;
  missingCount: number;
}

const statusBadgeClass: Record<string, string> = {
  completed: "badge-success",
  success: "badge-success",
  pending: "badge-warning",
  running: "badge-info",
  processing: "badge-info",
  failed: "badge-danger",
  error: "badge-danger",
};

const ScenarioSubmissionsList: React.FC<ScenarioSubmissionsListProps> = ({
  challengeId,
  closed,
  missingCount,
}) => {
  const navigate = useNavigate();
  const { activeClassroom } = useAuth();
  const [decisions, setSubmissions] = useState<
    SubmissionWithProcessingStatus[]
  >([]);
  const sequence = React.useRef(0);
  const [totalRecords, setTotalRecords] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);

  // Pagination state
  const [first, setFirst] = useState(0);
  const [rows, setRows] = useState(25);

  // Sorting state
  const [completionFilter, setCompletionFilter] = useState("");
  const [sortField, setSortField] = useState<string>("studentSubmittedAt");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");

  const fetchSubmissions = useCallback(
    async (silent = false) => {
      if (!challengeId || !activeClassroom?._id) return;

      const request = ++sequence.current;
      if (!silent) {
        setIsLoading(true);
      }
      setError(null);
      try {
        const page = Math.floor(first / rows);

        const response = await decisionService.search({
          classroomId: activeClassroom._id,
          page,
          pageSize: rows,
          sortField: sortField || "studentSubmittedAt",
          sortDirection: sortOrder || "desc",
          filters: [
            ...(completionFilter === "OUTSTANDING"
              ? [
                  {
                    field: "completionStatus",
                    operator: "in",
                    value: ["PENDING", "OVERDUE"],
                  },
                ]
              : completionFilter
                ? [
                    {
                      field: "completionStatus",
                      operator: "eq",
                      value: completionFilter,
                    },
                  ]
                : []),
            { field: "challengeId", operator: "eq", value: challengeId },
          ],
          includeJobs: false,
          includeRoster: true,
        });

        if (request !== sequence.current) return;
        const responseData = response.data || [];
        const total = response.total || 0;

        setSubmissions(responseData as SubmissionWithProcessingStatus[]);
        setTotalRecords(total);
      } catch (err) {
        if (request !== sequence.current) return;
        console.error("Failed to fetch decisions:", err);
        if (!silent) {
          setError("Failed to load decisions");
        }
      } finally {
        if (!silent && request === sequence.current) {
          setIsLoading(false);
        }
      }
    },
    [
      challengeId,
      activeClassroom,
      first,
      rows,
      sortField,
      sortOrder,
      completionFilter,
    ],
  );

  // Fetch decisions when filters, pagination, or sort change
  useEffect(() => {
    if (!activeClassroom?._id) return;
    void fetchSubmissions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    challengeId,
    activeClassroom,
    first,
    rows,
    sortField,
    sortOrder,
    completionFilter,
  ]);

  const onPage = (e: { first: number; rows: number }) => {
    setFirst(e.first);
    setRows(e.rows);
  };

  const onSort = (e: { sortField?: string; sortOrder?: 0 | 1 | -1 | null }) => {
    // Special handling for generation.method column:
    // If it's already sorted by generation.method, clicking again switches to submittedAt asc
    if (
      e.sortField === "generation.method" &&
      sortField === "generation.method"
    ) {
      // Switch to submittedAt ascending on second click
      setSortField("studentSubmittedAt");
      setSortOrder("asc");
      return;
    }

    setSortField(e.sortField || "");
    if (e.sortOrder === 1) {
      setSortOrder("asc");
    } else if (e.sortOrder === -1) {
      setSortOrder("desc");
    } else {
      // When sortOrder is null, default to desc for other columns
      setSortOrder("desc");
    }
  };

  const handleExportClick = () => {
    setShowExportDialog(true);
  };

  const handleExport = useCallback(async () => {
    return await challengeService.exportSubmissions(challengeId, {});
  }, [challengeId]);

  if (error) {
    return (
      <div className="card text-center">
        <p className="text-red-400 mb-4">{error}</p>
        <button onClick={() => void fetchSubmissions()} className="btn-teal">
          Try Again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button
          className={!completionFilter ? "btn-teal" : "btn-outline"}
          aria-pressed={!completionFilter}
          onClick={() => {
            setFirst(0);
            setCompletionFilter("");
          }}
        >
          All students
        </button>
        <button
          className={
            completionFilter === "COMPLETED" ? "btn-teal" : "btn-outline"
          }
          aria-pressed={completionFilter === "COMPLETED"}
          onClick={() => {
            setFirst(0);
            setCompletionFilter("COMPLETED");
          }}
        >
          Completed
        </button>
        <button
          type="button"
          className={`rounded-lg px-3 py-2 text-sm font-semibold ${closed ? "text-rose-900 bg-rose-100" : "text-amber-900 bg-amber-100"} ${completionFilter === (closed ? "NOT_COMPLETED" : "OUTSTANDING") ? "ring-2 ring-current" : ""}`}
          aria-pressed={
            completionFilter === (closed ? "NOT_COMPLETED" : "OUTSTANDING")
          }
          onClick={() => {
            setFirst(0);
            setCompletionFilter(closed ? "NOT_COMPLETED" : "OUTSTANDING");
          }}
        >
          {closed ? "Not completed" : "Still open"} ({missingCount})
        </button>
      </div>
      {isLoading ? (
        <div className="card">
          <p className="text-text-muted">Loading decisions...</p>
        </div>
      ) : (
        <DataTable
          value={decisions}
          emptyMessage="No students match this filter."
          loading={isLoading}
          dataKey="rowKey"
          onRowClick={(e) => {
            const decision = e.data as SubmissionWithMember;
            if (decision._id) navigate(`/decisions/${decision._id}`);
          }}
          selectionMode="single"
          paginator
          rows={rows}
          first={first}
          totalRecords={totalRecords}
          onPage={onPage}
          onSort={onSort}
          sortField={sortField}
          sortOrder={sortOrder === "asc" ? 1 : sortOrder === "desc" ? -1 : null}
          rowsPerPageOptions={[10, 25, 50, 100]}
          lazy
          header={
            <div className="flex flex-row justify-between items-center">
              <div className="flex flex-wrap gap-2">
                <span className="self-center text-sm text-text-muted">
                  {totalRecords} {totalRecords === 1 ? "student" : "students"}
                </span>
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() =>
                    navigate(`/decisions?challengeId=${challengeId}`)
                  }
                  disabled={isLoading}
                  aria-label="View all decisions"
                >
                  <i className="pi pi-list mr-2" />
                  View All Decisions
                </button>
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => void fetchSubmissions()}
                  disabled={isLoading}
                  aria-label="Refresh decisions"
                >
                  <i className="pi pi-refresh mr-2" />
                  Refresh
                </button>
                <button
                  type="button"
                  className="btn-teal"
                  onClick={handleExportClick}
                >
                  Export
                </button>
              </div>
            </div>
          }
        >
          <Column
            header="Name"
            sortable
            sortField="member.firstName"
            body={(rowData) => {
              const first = rowData.member?.firstName || "";
              const last = rowData.member?.lastName || "";
              return first || last ? `${first} ${last}`.trim() : "—";
            }}
          />
          <Column
            header="Completion"
            body={(row) => <CompletionBadge data={row} />}
          />
          <Column
            header="Student submitted"
            sortable
            sortField="studentSubmittedAt"
            body={(row) =>
              row.studentSubmittedAt
                ? new Date(row.studentSubmittedAt).toLocaleString()
                : "—"
            }
          />
          <Column
            header="Decision source"
            sortable
            sortField="generation.method"
            body={(row) =>
              row.generation?.method
                ? getDecisionGenerationMethodLabel(row.generation.method)
                : "No decision"
            }
          />
          <Column
            header="Profile Name"
            sortable
            sortField="profile.shopName"
            body={(rowData) => {
              return rowData.profile?.shopName || "—";
            }}
          />
          <Column
            header="Student ID"
            sortable
            sortField="profile.studentId"
            body={(rowData) => rowData.profile?.studentId || "—"}
          />
          <Column
            field="processingStatus"
            header="Processing Status"
            sortable
            sortField="processingStatus"
            body={(rowData) => {
              const decision = rowData as SubmissionWithProcessingStatus;
              const status = decision.processingStatus;
              if (!status) return "—";
              return (
                <span
                  className={`badge ${statusBadgeClass[status] || "badge-info"}`}
                >
                  {status}
                </span>
              );
            }}
          />
        </DataTable>
      )}

      <ExportDialog
        visible={showExportDialog}
        onHide={() => setShowExportDialog(false)}
        onExport={handleExport}
        exportName="decisions"
      />
    </div>
  );
};

export default ScenarioSubmissionsList;
