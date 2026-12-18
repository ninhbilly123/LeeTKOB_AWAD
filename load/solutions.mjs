/**
 * Self-contained C++17 solutions for the PA#5 Criterion 4 80-submission load test.
 * Never imports or quotes any file from leetkob-eval/.
 *
 * Each solution implements a valid manual merge sort (no std::sort / qsort)
 * so every submission compiles cleanly inside the Docker C++17 sandbox, passes
 * all functional test cases (AC), and exercises both AST hard rules (C1) and
 * the semantic LLM constraint checker (C2).
 */

export const LOAD_TEST_CASES = [
  {
    id: "tc_1",
    ordinal: 1,
    input: "5\n4 2 5 1 3\n",
    expectedOutput: "1 2 3 4 5\n",
    isHidden: false,
  },
  {
    id: "tc_2",
    ordinal: 2,
    input: "1\n42\n",
    expectedOutput: "42\n",
    isHidden: false,
  },
  {
    id: "tc_3",
    ordinal: 3,
    input: "6\n9 -1 0 9 3 -5\n",
    expectedOutput: "-5 -1 0 3 9 9\n",
    isHidden: true,
  },
  {
    id: "tc_4",
    ordinal: 4,
    input: "4\n4 3 2 1\n",
    expectedOutput: "1 2 3 4\n",
    isHidden: true,
  },
];

export const LOAD_TEST_CONSTRAINTS = [
  {
    id: "C1",
    code: "C1",
    checkType: "HARD_RULE",
    banPatterns: ["std::sort", "std::stable_sort", "qsort"],
    text: "Do not call a library sort function (`std::sort`, `std::stable_sort`, `qsort`).",
    deduction: 3,
  },
  {
    id: "C2",
    code: "C2",
    checkType: "LLM",
    text: "Implement merge sort recursively (divide array into two halves, sort each half, then merge).",
    deduction: 4,
  },
];

/**
 * Generates a valid C++17 merge sort solution for slot index `slotNumber` (1..80).
 * Uses only generic slot numbers (zero student PII) while producing distinct payloads.
 */
export function buildLoadTestCppSolution(slotNumber) {
  const safeSlot = Math.max(1, Math.floor(Number(slotNumber) || 1));
  return `#include <iostream>
#include <vector>

// PA5 concurrent load test variant ${safeSlot}
static void mergeHalves(std::vector<int>& data, int left, int mid, int right, std::vector<int>& scratch) {
  int i = left;
  int j = mid + 1;
  int out = left;
  while (i <= mid && j <= right) {
    if (data[i] <= data[j]) {
      scratch[out++] = data[i++];
    } else {
      scratch[out++] = data[j++];
    }
  }
  while (i <= mid) {
    scratch[out++] = data[i++];
  }
  while (j <= right) {
    scratch[out++] = data[j++];
  }
  for (int idx = left; idx <= right; ++idx) {
    data[idx] = scratch[idx];
  }
}

static void mergeSortRange(std::vector<int>& data, int left, int right, std::vector<int>& scratch) {
  if (left >= right) {
    return;
  }
  int mid = left + (right - left) / 2;
  mergeSortRange(data, left, mid, scratch);
  mergeSortRange(data, mid + 1, right, scratch);
  mergeHalves(data, left, mid, right, scratch);
}

int main() {
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);

  int n = 0;
  if (!(std::cin >> n)) {
    return 0;
  }
  std::vector<int> values(n);
  for (int i = 0; i < n; ++i) {
    std::cin >> values[i];
  }
  std::vector<int> scratch(n);
  if (n > 1) {
    mergeSortRange(values, 0, n - 1, scratch);
  }
  for (int i = 0; i < n; ++i) {
    if (i > 0) {
      std::cout << ' ';
    }
    std::cout << values[i];
  }
  std::cout << '\\n';
  return 0;
}
`;
}
