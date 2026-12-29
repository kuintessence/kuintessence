import type { SandboxLanguage } from "@kuintessence/shared/browser";
import * as monaco from "monaco-editor";
import { useEffect, useRef } from "react";
import "../../lib/monaco-env";
import { useTheme } from "../ThemeProvider";

export function SandboxCodeEditor({
  language,
  ariaLabel,
  onChange,
  value,
}: {
  language: SandboxLanguage;
  ariaLabel?: string;
  onChange: (next: string) => void;
  value: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const onChangeRef = useRef(onChange);
  const { resolved } = useTheme();
  const initialOptionsRef = useRef({ language, resolved, value, ariaLabel });

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!containerRef.current) return;
    const initial = initialOptionsRef.current;
    const editor = monaco.editor.create(containerRef.current, {
      value: initial.value,
      ...(initial.ariaLabel ? { ariaLabel: initial.ariaLabel } : {}),
      language:
        initial.language === "nodejs"
          ? "javascript"
          : initial.language === "bash"
            ? "shell"
            : "python",
      theme: initial.resolved === "dark" ? "vs-dark" : "vs",
      fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, monospace",
      fontSize: 13,
      tabSize: initial.language === "python" ? 4 : 2,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      wordWrap: "on",
      automaticLayout: true,
      renderWhitespace: "boundary",
      padding: { top: 12, bottom: 12 },
    });
    editorRef.current = editor;
    const subscription = editor.onDidChangeModelContent((event) => {
      if (event.isFlush) return;
      onChangeRef.current(editor.getValue());
    });
    return () => {
      subscription.dispose();
      editor.dispose();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const nextLanguage =
      language === "nodejs" ? "javascript" : language === "bash" ? "shell" : "python";
    monaco.editor.setModelLanguage(model, nextLanguage);
    editor.updateOptions({ tabSize: language === "python" ? 4 : 2 });
  }, [language]);

  useEffect(() => {
    const editor = editorRef.current;
    if (editor && editor.getValue() !== value) editor.setValue(value);
  }, [value]);

  useEffect(() => {
    monaco.editor.setTheme(resolved === "dark" ? "vs-dark" : "vs");
  }, [resolved]);

  return (
    <div
      ref={containerRef}
      data-testid="sandbox-code-editor"
      className="h-[56vh] min-h-[420px] overflow-hidden border-border "
    />
  );
}
