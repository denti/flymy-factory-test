import type { WebsitesData } from "~/types";

const websites: WebsitesData = {
  favorites: {
    title: "FlyMy.AI Shortcuts",
    sites: [
      {
        id: "flymy-home",
        title: "FlyMy.AI",
        img: "logo/favicon.svg",
        link: "https://flymy.ai/",
        inner: true
      },
      {
        id: "flymy-models",
        title: "Models",
        img: "img/sites/astral.svg",
        link: "https://flymy.ai/models/",
        inner: true
      },
      {
        id: "flymy-github",
        title: "GitHub",
        img: "img/sites/github.svg",
        link: "https://github.com/denti/flymy-factory-test",
        inner: true
      },
      {
        id: "arxiv",
        title: "arXiv",
        img: "img/sites/arxiv.png",
        link: "https://arxiv.org/",
        inner: true
      },
      {
        id: "hacker-news",
        title: "HN",
        img: "img/sites/hacker.svg",
        link: "https://news.ycombinator.com/",
        inner: true
      }
    ]
  },
  freq: {
    title: "Voice Cursor Stack",
    sites: [
      {
        id: "qwen3-vl",
        title: "Qwen3-VL-4B",
        img: "img/icons/terminal.png",
        link: "https://flymy.ai/models/",
        inner: true
      },
      {
        id: "whisper-stt",
        title: "Whisper STT",
        img: "img/icons/notes.svg",
        link: "https://flymy.ai/docs/",
        inner: true
      },
      {
        id: "gpu-broker",
        title: "RTX 4090",
        img: "img/icons/calculator.svg",
        link: "https://flymy.ai/",
        inner: true
      }
    ]
  }
};

export default websites;
