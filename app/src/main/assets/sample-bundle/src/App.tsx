import { useState } from "react";

export function App({ title }: { title: string }) {
  const [clicks, setClicks] = useState(0);
  return (
    <div className="app" onClick={() => setClicks(clicks + 1)}>
      {title} (clicks: {clicks})
    </div>
  );
}
