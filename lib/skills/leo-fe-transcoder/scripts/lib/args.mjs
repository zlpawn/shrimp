// 解析命令行：位置参数 + --flag value / --flag（布尔）。booleans 里列出的 flag 不吃后面的参数
export function parseArgs(argv, booleans = []) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) positional.push(a);
    else if (booleans.includes(a.slice(2))) flags[a.slice(2)] = true;
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) flags[a.slice(2)] = argv[++i];
    else flags[a.slice(2)] = true;
  }
  return { positional, flags };
}
