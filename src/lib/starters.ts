export const LANGS = ['c', 'cpp', 'java', 'python'] as const
export type Lang = typeof LANGS[number]
export const isLang = (l: string): l is Lang => (LANGS as readonly string[]).includes(l)
export const STARTERS: Record<Lang, string> = {
  c: `#include <stdio.h>\n\nint main(void) {\n    // Read input with scanf, print the answer with printf\n    return 0;\n}\n`,
  cpp: `#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    // Read input with cin, print the answer with cout\n    return 0;\n}\n`,
  java: `import java.util.*;\n\n// The public class MUST be named Main\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // Read input with sc, print the answer with System.out\n    }\n}\n`,
  python: `# Read input with input(), print the answer with print()\n`,
}
export const LANG_LABEL: Record<Lang, string> = { c: 'C', cpp: 'C++ (GCC)', java: 'Java (class Main)', python: 'Python 3' }
