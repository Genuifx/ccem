import { useMemo } from 'react';

/** One element per line is what lets wrapped lines keep their number; past this it costs too much. */
const NUMBERED_LINE_LIMIT = 4000;

export function WorkspaceSourceView({ content }: { content: string }) {
  const lines = useMemo(() => {
    const split = content.replace(/\r\n?/g, '\n').split('\n');
    if (split.length > 1 && split[split.length - 1] === '') split.pop();
    return split.length <= NUMBERED_LINE_LIMIT ? split : null;
  }, [content]);

  if (!lines) {
    return <pre data-ccem-file-source className="ccem-source px-4">{content}</pre>;
  }
  return (
    <pre data-ccem-file-source className="ccem-source" style={{ ['--digits' as string]: String(lines.length).length }}>
      {lines.map((line, index) => (
        <span key={index} className="ccem-source-line" data-line={index + 1}>{line || ' '}{'\n'}</span>
      ))}
    </pre>
  );
}
