// .tsx sample - JSX yahan React.createElement(...) me convert hota hai.

interface CardProps {
  title: string;
  items: string[];
}

const List = (props: CardProps) => (
  <div className="card" style={{ margin: 0, background: "#0e1728" }}>
    <p className="muted">{props.title}</p>
    {props.items.map((item: string, i: number) => (
      <div className="row" key={i}>
        <span className="name">{item}</span>
        <span className="badge ok">ok</span>
      </div>
    ))}
  </div>
);

const mount = document.getElementById("tsx-mount");

if (mount) {
  mount.innerHTML = "";
  mount.appendChild(
    <List
      title="Ye block ek .tsx file se render hua hai (koi bundler nahi, sirf on-device transpile)."
      items={["JSX parsed", "Types stripped", "Served as ESM", "Rendered on device"]}
    />
  );
}

console.log("hello.tsx executed");
