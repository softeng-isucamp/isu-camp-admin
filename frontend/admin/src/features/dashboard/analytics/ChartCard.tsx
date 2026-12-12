import { ResponsiveContainer } from "recharts";

/** ResponsiveContainer with a starting size so charts also lay out in jsdom and before first measure. */
export function ChartArea({ height = 260, children }: { height?: number; children: React.ReactElement }) {
  return (
    <ResponsiveContainer width="100%" height={height} initialDimension={{ width: 640, height }}>
      {children}
    </ResponsiveContainer>
  );
}
