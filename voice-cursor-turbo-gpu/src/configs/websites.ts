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
        id: "gemini-vlm",
        title: "Gemini 3.8 Flash",
        img: "img/icons/terminal.png",
        link: "https://flymy.ai/models/",
        inner: true
      },
      {
        id: "cloud-stt",
        title: "Cloud STT (Low)",
        img: "img/icons/notes.svg",
        link: "https://flymy.ai/docs/",
        inner: true
      },
      {
        id: "zero-gpu",
        title: "Zero-GPU Cloud",
        img: "img/icons/calculator.svg",
        link: "https://flymy.ai/",
        inner: true
      }
    ]
  }
};

export default websites;
