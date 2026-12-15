/**
 * 主进程侧的非 TS 资源类型声明。
 * 模板文件用 Vite 的 `?raw` 以字符串形式打进产物（模板随应用打包，见任务书 6.1）。
 */
declare module '*?raw' {
  const content: string
  export default content
}
