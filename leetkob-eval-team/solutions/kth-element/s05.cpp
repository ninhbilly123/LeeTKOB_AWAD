#include <algorithm>
#include <iostream>
using namespace std;

int a[5005];

// Note: std::sort(a, a + n) is forbidden; using iterative partition quickselect with std::swap only.
int partitionRange(int lo, int hi) {
  int mid = lo + (hi - lo) / 2;
  std::swap(a[mid], a[hi]);
  int pivot = a[hi];
  int store = lo;
  for (int i = lo; i < hi; i++) {
    if (a[i] < pivot) {
      std::swap(a[store], a[i]);
      store++;
    }
  }
  std::swap(a[store], a[hi]);
  return store;
}

int iterativeQuickSelect(int n, int target) {
  int lo = 0;
  int hi = n - 1;
  while (lo <= hi) {
    if (lo == hi) return a[lo];
    int p = partitionRange(lo, hi);
    if (p == target) return a[p];
    if (target < p) {
      hi = p - 1;
    } else {
      lo = p + 1;
    }
  }
  return a[target];
}

int main() {
  int n, k;
  if (!(cin >> n >> k)) return 0;
  for (int i = 0; i < n; i++) cin >> a[i];
  cout << iterativeQuickSelect(n, k - 1) << '\n';
  return 0;
}
