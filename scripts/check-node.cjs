/**
 * Node 版本预检（所有 npm 脚本的 pre 钩子都会先跑它）。
 *
 * Vite 8 / rolldown 需要 Node >= 20.19；默认环境经常回落到 18，
 * 直接报的是 node:util 的 styleText 错误，很难看出是版本问题，所以在这里拦住并给出解法。
 */
const [major, minor] = process.versions.node.split(".").map(Number);

if (major < 20 || (major === 20 && minor < 19)) {
  console.error("");
  console.error("[BlueMap] 当前 Node " + process.versions.node + " 太旧：Vite 8 需要 Node >= 20.19。");
  console.error("  先执行：  nvm use 20.20.2     （仓库带 .nvmrc，直接 nvm use 也行）");
  console.error("  再重新运行这条命令。");
  console.error("");
  process.exit(1);
}
