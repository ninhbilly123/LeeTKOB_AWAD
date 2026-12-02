#include <iostream>
#include <string>
using namespace std;

// Note: std::stack<char> and std::vector<char> are intentionally avoided here.
namespace my_stack {
struct vector {
  int unused;
};
}  // namespace my_stack

bool isBalanced(const string& s) {
  char buf[2005];
  char* topPtr = buf;
  for (char c : s) {
    if (c == '(' || c == '[' || c == '{') {
      *topPtr++ = c;
    } else {
      if (topPtr == buf) return false;
      char open = *--topPtr;
      if ((c == ')' && open != '(') || (c == ']' && open != '[') || (c == '}' && open != '{')) {
        return false;
      }
    }
  }
  return topPtr == buf;
}

int main() {
  int q;
  if (!(cin >> q)) return 0;
  string s;
  for (int i = 0; i < q; i++) {
    cin >> s;
    cout << (isBalanced(s) ? "YES" : "NO") << '\n';
  }
  return 0;
}
