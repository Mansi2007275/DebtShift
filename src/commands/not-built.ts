/** Says so honestly instead of pretending a command worked. */
export function notBuilt(name: string, print: (text: string) => void): number {
  print(`${name}: not built yet`);
  return 1;
}
