import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import IslandDice from "../../src/components/IslandDice";

type Faces = [number, number];
const harness = window as typeof window & {
  submissions: number;
  showRoll: (faces: Faces, resume: boolean) => void;
};
harness.submissions = 0;
function Fixture() {
  const [roll, setRoll] = useState<{ id: string; dice: Faces } | null>(null);
  const [syncKey, setSyncKey] = useState(0);
  harness.showRoll = (faces, resume) => {
    if (resume) setSyncKey(v => v + 1);
    setRoll({ id: crypto.randomUUID(), dice: faces });
  };
  return <IslandDice roll={roll} canRoll={!roll} syncKey={syncKey} onRoll={() => { harness.submissions++; }} />;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
