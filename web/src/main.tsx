import React from "react";
import ReactDOM from "react-dom/client";
import { HumanEvaluation } from "./components/human-evaluation";
import "./comparison.css";
import { App } from "./App";
import "./index.css";
import "./studio.css";
import "./ensemble.css";

function Root() {
  const [hash, setHash] = React.useState(window.location.hash);
  React.useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const token = hash.startsWith("#evaluate/") ? hash.slice("#evaluate/".length) : null;
  return token !== null ? <HumanEvaluation key={token} token={token} /> : <App />;
}
ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><Root /></React.StrictMode>);
