// .tsx sample - JSX yahan react/jsx-runtime import me convert hota hai (esbuild),
// phir wo import esm.sh par point karta hai. Isliye is card ke liye internet chahiye.

interface RowProps {
  label: string;
  detail: string;
}

function Row({ label, detail }: RowProps) {
  return (
    <div className="row">
      <span className="name">{label}</span>
      <span className="muted">{detail}</span>
    </div>
  );
}

interface CardProps {
  title: string;
  rows: RowProps[];
}

function Card({ title, rows }: CardProps) {
  return (
    <div className="card" style={{ margin: 0, background: "#0e1728" }}>
      <p className="muted">{title}</p>
      {rows.map((row, i) => (
        <Row key={i} label={row.label} detail={row.detail} />
      ))}
    </div>
  );
}

const mount = document.getElementById("tsx-mount");

if (mount) {
  mount.innerHTML = "";
  mount.append(
    <Card
      title="Ye block ek .tsx file se render hua hai — koi bundler nahi, sirf on-device esbuild.wasm."
      rows={[
        { label: "JSX", detail: "parsed by esbuild" },
        { label: "Types", detail: "stripped" },
        { label: "React", detail: "esm.sh se" },
        { label: "Output", detail: "plain ESM" },
      ]}
    />
  );
}

console.log("hello.tsx executed");
