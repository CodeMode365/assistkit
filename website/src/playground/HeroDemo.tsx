import type { ReactNode } from "react";
import { LiveChat } from "./LiveChat";

/** The home page demo: the chat window next to the events it receives. */
export default function HeroDemo(): ReactNode {
  return <LiveChat views={["events", "http", "state"]} height={460} />;
}
