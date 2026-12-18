import React from "react";
import { calculationLabels, rankingLabel } from "../../utils/formatMetric";
import { useFormContext, useWatch } from "react-hook-form";

export type MetricDefinitionsFormValues = {
  label: string;
  description?: string;
  dataType: "number" | "string" | "boolean";
  format: "currency" | "count" | "units" | "percent" | "text";
  aiPromptRule?: string;
  aggregation: "sum" | "avg" | "last" | "max" | "min" | "none";
  leaderboardSortDirection: "asc" | "desc";
  isPrimaryLeaderboardMetric: boolean;
  displayIn: {
    table: boolean;
    kpi: boolean;
    chart: boolean;
    leaderboard: boolean;
    studentLeaderboard: boolean;
    detail: boolean;
  };
  defaultInitialValueText?: string;
  sortOrder?: number;
  isActive: boolean;
};

type Props = {
  disabled?: boolean;
};

const MetricDefinitionsForm: React.FC<Props> = ({ disabled }) => {
  const { register, control } = useFormContext<MetricDefinitionsFormValues>();
  const dataType = useWatch({ control, name: "dataType" });
  const [active, label, aggregation, direction] = useWatch({
    control,
    name: ["isActive", "label", "aggregation", "leaderboardSortDirection"],
  });
  const canRank = active && dataType === "number";
  const metric = label?.trim() || "this metric";
  const explanations = {
    sum: `the total of ${metric} across challenges`,
    avg: `the average of ${metric} across challenges with a recorded value`,
    last: `the latest recorded value of ${metric}`,
    max: `the highest recorded value of ${metric} across challenges`,
    min: `the lowest recorded value of ${metric} across challenges`,
    none: `the latest recorded value of ${metric} without combining results`,
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <label className="label" htmlFor="md-label">
          Label *
        </label>
        <input
          id="md-label"
          className="input"
          disabled={disabled}
          {...register("label", { required: true })}
        />
      </div>

      <div className="!grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <label className="label" htmlFor="md-dataType">
            Data type *
          </label>
          <select
            id="md-dataType"
            className="input"
            disabled={disabled}
            {...register("dataType", { required: true })}
          >
            <option value="number">Number</option>
            <option value="string">String</option>
            <option value="boolean">Boolean</option>
          </select>
        </div>

        <div>
          <label className="label" htmlFor="md-format">
            Format *
          </label>
          <select
            id="md-format"
            className="input"
            disabled={disabled}
            {...register("format", { required: true })}
          >
            <option value="count">Count</option>
            <option value="units">Units</option>
            <option value="currency">Currency</option>
            <option value="percent">Percent</option>
            <option value="text">Text</option>
          </select>
        </div>
      </div>

      <div className="!grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <label className="label" htmlFor="md-description">
            Description
          </label>
          <textarea
            id="md-description"
            rows={3}
            className="input h-full max-h-28 min-h-24"
            disabled={disabled}
            {...register("description")}
          />
        </div>
        <div>
          <label className="label" htmlFor="md-aiPromptRule">
            AI calculation rule
          </label>
          <textarea
            id="md-aiPromptRule"
            rows={3}
            className="input max-h-28 min-h-24"
            placeholder="e.g. revenue = sales * realizedUnitPrice"
            disabled={disabled}
            {...register("aiPromptRule")}
          />
          <p className="mt-1 text-xs text-text-secondary">
            Sent to the AI when computing this metric.
          </p>
        </div>
      </div>

      <section className="rounded-lg border border-ui-border bg-ui-surface-muted p-4">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">
            Visibility
          </h3>
          <p className="mt-0.5 text-xs text-text-secondary">
            Choose where this metric appears for instructors and students.
          </p>
        </div>
        <div className="!grid grid-cols-2 gap-2 pt-3 sm:grid-cols-4">
          {(["table", "kpi", "chart", "detail"] as const).map((slot) => (
            <label
              key={slot}
              className="flex items-center gap-2 rounded-md border border-ui-border bg-ui-surface px-3 py-2 text-sm"
            >
              <input
                type="checkbox"
                disabled={disabled}
                {...register(`displayIn.${slot}` as const)}
              />
              {slot === "kpi"
                ? "KPI"
                : `${slot[0].toUpperCase()}${slot.slice(1)}`}
            </label>
          ))}
        </div>

        <div className="my-4 border-t border-ui-border" />

        <div className="flex flex-col gap-3">
          <div>
            <h3 className="text-sm font-semibold text-text-primary">
              Leaderboard
            </h3>
            <p className="mt-1 text-xs text-text-secondary">
              {canRank
                ? "Teachers see all calculated results. Students see the top five store names and scores from released challenges, plus their own rank."
                : "Only active numeric metrics can be ranked."}
            </p>
          </div>
          <div className="!grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                disabled={disabled || !canRank}
                {...register("displayIn.leaderboard")}
              />
              Show on teacher leaderboard
            </label>
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                disabled={disabled || !canRank}
                {...register("displayIn.studentLeaderboard")}
              />
              Show on student leaderboard
            </label>
            <div>
              <label className="label" htmlFor="md-aggregation">
                Calculation *
              </label>
              <select
                id="md-aggregation"
                className="input"
                disabled={disabled}
                {...register("aggregation", { required: true })}
              >
                {Object.entries(calculationLabels).map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-text-secondary">
                Also used for classroom totals.
              </p>
            </div>
            <div>
              <label className="label" htmlFor="md-leaderboard-direction">
                Ranking
              </label>
              <select
                id="md-leaderboard-direction"
                className="input"
                disabled={disabled || !canRank}
                {...register("leaderboardSortDirection")}
              >
                <option value="desc">{rankingLabel("desc")}</option>
                <option value="asc">{rankingLabel("asc")}</option>
              </select>
            </div>
          </div>
          {canRank && (
            <p
              className="rounded-md bg-brand-teal/10 p-3 text-sm text-text-primary"
              aria-live="polite"
            >
              Stores are ranked by {explanations[aggregation]}.{" "}
              {rankingLabel(direction)}.
            </p>
          )}
          <label className="flex items-start gap-3 rounded-md border border-ui-border bg-ui-surface px-3 py-2.5">
            <input
              className="mt-1"
              type="checkbox"
              disabled={disabled || !canRank}
              {...register("isPrimaryLeaderboardMetric")}
            />
            <span>
              <span className="block text-sm font-medium text-text-primary">
                Primary metric
              </span>
              <span className="block text-xs text-text-secondary">
                Used for private weekly class standing and debriefs, even when
                hidden on both leaderboards.
              </span>
            </span>
          </label>
        </div>
      </section>

      <div className="!grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div>
          <label className="label" htmlFor="md-default">
            Initial value (optional)
          </label>
          <input
            id="md-default"
            className="input"
            placeholder="e.g. 0 or 1000"
            disabled={disabled}
            {...register("defaultInitialValueText")}
          />
        </div>

        <div>
          <label className="label" htmlFor="md-sortOrder">
            Sort order
          </label>
          <input
            id="md-sortOrder"
            type="number"
            className="input"
            disabled={disabled}
            {...register("sortOrder", { valueAsNumber: true })}
          />
        </div>

        <div>
          <span className="label">Status</span>
          <label className="flex min-h-11 items-center gap-2 rounded-lg border border-ui-border bg-ui-surface px-4 py-2.5 text-sm font-medium">
            <input
              id="md-isActive"
              type="checkbox"
              disabled={disabled}
              {...register("isActive")}
            />
            Active
          </label>
        </div>
      </div>
    </div>
  );
};

export default MetricDefinitionsForm;
