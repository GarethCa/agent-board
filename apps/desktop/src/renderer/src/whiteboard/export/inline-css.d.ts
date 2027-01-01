// A style sheet as text, as Vite gives one imported with `?inline`.
declare module '*.css?inline' {
  const css: string;
  export default css;
}
