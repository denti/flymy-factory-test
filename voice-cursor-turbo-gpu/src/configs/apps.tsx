import { appBarHeight } from "~/utils";
import type { AppsData } from "~/types";

const apps: AppsData[] = [
  {
    id: "launchpad",
    title: "Launchpad",
    desktop: false,
    img: "img/icons/launchpad.png"
  },
  {
    id: "notes",
    title: "Notes",
    desktop: true,
    width: 680,
    height: 440,
    x: -40,
    y: 24,
    img: "img/icons/notes.svg",
    content: <Notes />
  },
  {
    id: "calculator",
    title: "Calculator",
    desktop: true,
    width: 280,
    height: 410,
    minWidth: 260,
    minHeight: 380,
    x: 240,
    y: 28,
    img: "img/icons/calculator.svg",
    content: <Calculator />
  },
  {
    id: "terminal",
    title: "Terminal",
    desktop: true,
    width: 640,
    height: 400,
    x: -20,
    y: 36,
    img: "img/icons/terminal.png",
    content: <Terminal />
  },
  {
    id: "safari",
    title: "Safari",
    desktop: true,
    width: 820,
    height: 500,
    minWidth: 420,
    minHeight: 280,
    x: 10,
    y: 24,
    img: "img/icons/safari.png",
    content: <Safari />
  },
  {
    id: "turbobench",
    title: "Turbo Bench",
    desktop: true,
    img: "img/icons/turbobench.svg",
    width: 720,
    height: 450,
    minWidth: 520,
    minHeight: 380,
    x: 0,
    y: 44,
    content: <TurboBench />
  },
  {
    id: "facetime",
    title: "FaceTime",
    desktop: true,
    img: "img/icons/facetime.png",
    width: 620,
    height: 390 + appBarHeight,
    minWidth: 360,
    minHeight: 240 + appBarHeight,
    aspectRatio: 1.6,
    x: -60,
    y: 28,
    content: <FaceTime />
  }
];

export default apps;
