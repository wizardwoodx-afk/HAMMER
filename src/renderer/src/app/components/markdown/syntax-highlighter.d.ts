/**
 * Ambient type shims for `react-syntax-highlighter` v15.
 *
 * The package ships no type declarations and `@types/react-syntax-highlighter`
 * is not installed — these ambient modules cover exactly the surface SELFIMPULSE
 * uses: the `PrismLight` highlighter and the prism grammar modules we
 * register. Nothing else.
 */
declare module "react-syntax-highlighter" {
  import type { ComponentType, CSSProperties, HTMLAttributes, ReactNode } from "react";

  /** A refractor/prism grammar — a function that registers itself on a prism instance. */
  export type PrismLanguage = (refractor: unknown) => void;

  export interface SyntaxHighlighterProps {
    language?: string;
    /** The code to highlight (a plain string is what we feed it). */
    children?: string | ReactNode;
    /**
     * v15 theme format: selector keys (`code[class*="language-"]`) plus token
     * keys (`comment`, `keyword`, …) mapping to inline style objects.
     */
    style?: { [key: string]: CSSProperties };
    customStyle?: CSSProperties;
    codeTagProps?: HTMLAttributes<HTMLElement> & { style?: CSSProperties };
    showLineNumbers?: boolean;
    showInlineLineNumbers?: boolean;
    startingLineNumber?: number;
    lineNumberStyle?: CSSProperties;
    wrapLines?: boolean;
    wrapLongLines?: boolean;
    lineProps?:
      | Record<string, unknown>
      | ((lineNumber: number | boolean) => Record<string, unknown>);
    PreTag?: string | ComponentType<Record<string, unknown>>;
    CodeTag?: string | ComponentType<Record<string, unknown>>;
    useInlineStyles?: boolean;
  }

  export type RegisterableSyntaxHighlighter = ComponentType<SyntaxHighlighterProps> & {
    registerLanguage: (name: string, language: PrismLanguage) => void;
    alias: (name: string, alias: string | string[]) => void;
  };

  export const Prism: RegisterableSyntaxHighlighter;
  export const PrismLight: RegisterableSyntaxHighlighter;
  export const PrismAsync: RegisterableSyntaxHighlighter;
  export const PrismAsyncLight: RegisterableSyntaxHighlighter;
  export const Light: RegisterableSyntaxHighlighter;
  export const LightAsync: RegisterableSyntaxHighlighter;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/tsx" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/typescript" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/javascript" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/jsx" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/json" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/bash" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/css" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/markdown" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/python" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}

declare module "react-syntax-highlighter/dist/esm/languages/prism/sql" {
  const language: import("react-syntax-highlighter").PrismLanguage;
  export default language;
}
