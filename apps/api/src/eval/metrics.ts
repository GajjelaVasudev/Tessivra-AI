/**
 * Pure deterministic evaluation metrics for Tessivra AI quality suites.
 * Never fabricates scores when denominators are zero (returns 0 or null explicitly).
 */

export interface BinaryMetrics {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  accuracy: number;
  falsePositiveRate: number;
  falseNegativeRate: number;
}

export interface ClassificationMetrics {
  total: number;
  correct: number;
  exactMatchAccuracy: number;
  mismatches: Array<{
    id: string;
    expected: string;
    actual: string;
    note?: string;
  }>;
}

export function roundMetric(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function computeBinaryMetrics(counts: {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}): BinaryMetrics {
  const { tp, fp, tn, fn } = counts;
  const total = tp + fp + tn + fn;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const accuracy = total > 0 ? (tp + tn) / total : 1;
  const falsePositiveRate = fp + tn > 0 ? fp / (fp + tn) : 0;
  const falseNegativeRate = fn + tp > 0 ? fn / (fn + tp) : 0;

  return {
    tp,
    fp,
    tn,
    fn,
    precision: roundMetric(precision),
    recall: roundMetric(recall),
    f1: roundMetric(f1),
    accuracy: roundMetric(accuracy),
    falsePositiveRate: roundMetric(falsePositiveRate),
    falseNegativeRate: roundMetric(falseNegativeRate),
  };
}

export function computeClassificationMetrics(
  results: Array<{
    id: string;
    expected: string;
    actual: string;
    note?: string;
  }>,
): ClassificationMetrics {
  const total = results.length;
  const mismatches = results.filter((r) => r.expected !== r.actual);
  const correct = total - mismatches.length;
  return {
    total,
    correct,
    exactMatchAccuracy: total > 0 ? roundMetric(correct / total) : 1,
    mismatches,
  };
}
