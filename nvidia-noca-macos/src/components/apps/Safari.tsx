import React from "react";
import { websites, wallpapers } from "~/configs";
import { checkURL } from "~/utils";
import type { SiteSectionData, SiteData } from "~/types";

interface SafariState {
  goURL: string;
  currentURL: string;
}

interface SafariProps {
  width?: number;
}

interface NavProps {
  width: number;
  setGoURL: (url: string) => void;
}

interface NavSectionProps extends NavProps {
  section: SiteSectionData;
}

const NavSection = ({ width, section, setGoURL }: NavSectionProps) => {
  const grid = width < 640 ? "grid-cols-4" : "grid-cols-9";

  return (
    <div className="mx-auto w-full max-w-screen-md" p="t-8 x-4">
      <div className="font-medium ml-2" text="xl sm:2xl">
        {section.title}
      </div>
      <div className={`mt-3 grid grid-flow-row ${grid}`}>
        {section.sites.map((site: SiteData) => (
          <div key={`safari-nav-${site.id}`} className="h-28 flex flex-col">
            <div className="size-16 mx-auto rounded-md overflow-hidden bg-white">
              {site.img ? (
                <img
                  src={site.img}
                  alt={site.title}
                  title={site.title}
                  onClick={
                    site.inner ? () => setGoURL(site.link) : () => window.open(site.link)
                  }
                />
              ) : (
                <div
                  className="size-full flex-center cursor-default text-black"
                  onClick={
                    site.inner ? () => setGoURL(site.link) : () => window.open(site.link)
                  }
                >
                  <span text-lg>{site.title}</span>
                </div>
              )}
            </div>
            <span m="t-2 x-auto" text-sm>
              {site.title}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

const numTracker = Math.floor(Math.random() * 99 + 1);

const NavPage = ({ width, setGoURL }: NavProps) => {
  const dark = useStore((state) => state.dark);

  const grid = width < 640 ? "grid-cols-4" : "grid-cols-8";
  const span = width < 640 ? "col-span-3" : "col-span-7";

  return (
    <div
      className="w-full safari-content overflow-y-scroll bg-center bg-cover text-c-black"
      style={{
        backgroundImage: `url(${dark ? wallpapers.night : wallpapers.day})`
      }}
    >
      <div className="w-full min-h-full pt-8 bg-c-100/80 backdrop-blur-2xl">
        {/* Favorites */}
        <NavSection section={websites.favorites} setGoURL={setGoURL} width={width} />

        {/* Frequently Visited */}
        <NavSection section={websites.freq} setGoURL={setGoURL} width={width} />

        {/* Privacy Report */}
        <div className="mx-auto w-full max-w-screen-md" p="t-8 x-4 b-16">
          <div font="medium" text="xl sm:2xl">
            Privacy Report
          </div>
          <div
            className={`h-16 w-full mt-4 grid ${grid} shadow-md rounded-xl text-sm`}
            bg="gray-50/70 dark:gray-600/50"
          >
            <div className="col-start-1 col-span-1 flex-center space-x-2">
              <span className="i-fa-solid:shield-alt text-2xl" />
              <span className="text-xl">{numTracker}</span>
            </div>
            <div className={`col-start-2 ${span} hstack px-2`}>
              In the last seven days, Safari has prevent {numTracker} tracker from
              profiling you.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const NoInternetPage = () => {
  const dark = useStore((state) => state.dark);

  return (
    <div
      className="w-full safari-content bg-blue-50 overflow-y-scroll bg-center bg-cover"
      style={{
        backgroundImage: `url(${dark ? wallpapers.night : wallpapers.day})`
      }}
    >
      <div className="w-full h-full pb-10 backdrop-blur-2xl flex-center text-c-600 bg-c-100/80">
        <div className="text-center">
          <div className="text-2xl font-bold">You Are Not Connected to the Internet</div>
          <div className="pt-4 text-sm">
            This page can't be displayed because your computer is currently offline.
          </div>
        </div>
      </div>
    </div>
  );
};

const Safari = ({ width }: SafariProps) => {
  const wifi = useStore((state) => state.wifi);
  const [state, setState] = useState<SafariState>({
    goURL: "",
    currentURL: ""
  });
  const [nocaSession, setNocaSession] = useState<string>("");
  const [nocaShot, setNocaShot] = useState<string | null>(null);
  const [nocaMeta, setNocaMeta] = useState<string>("");
  const [nocaLoading, setNocaLoading] = useState<boolean>(false);
  const [nocaErr, setNocaErr] = useState<string | null>(null);
  const [clickIdx, setClickIdx] = useState<string>("");

  const loadViaNvidiaChromium = async (url: string, existingSession?: string) => {
    const fm = (window as any).flymy;
    if (!fm?.call) return;
    setNocaLoading(true);
    setNocaErr(null);
    try {
      const res = await fm.call("noca_rpc", {
        action: "browser_open",
        url,
        session_id: existingSession ?? nocaSession
      });
      if (res?.session_id) setNocaSession(res.session_id);
      if (res?.screenshot_data_url) {
        setNocaShot(res.screenshot_data_url);
        const st = res.state;
        setNocaMeta(
          st && typeof st === "object"
            ? `${st.title || url} · ${(st.interactive_elements || "").slice(0, 260)}`
            : ""
        );
      } else if (res?.bootstrapping) {
        setNocaErr(`NVIDIA Chromium booting (${res.stage || "starting"})... try Refresh in 20s`);
      } else {
        setNocaErr(res?.error || "NVIDIA Chromium returned no screenshot");
      }
    } catch (err: any) {
      setNocaErr(err?.message || "NVIDIA Chromium runtime is parked ($0/h)");
    } finally {
      setNocaLoading(false);
    }
  };

  const clickChromiumElement = async () => {
    const fm = (window as any).flymy;
    if (!fm?.call || !nocaSession || clickIdx.trim() === "") return;
    setNocaLoading(true);
    try {
      const res = await fm.call("noca_rpc", {
        action: "browser_click",
        session_id: nocaSession,
        index: parseInt(clickIdx, 10)
      });
      if (res?.screenshot_data_url) setNocaShot(res.screenshot_data_url);
      if (res?.state?.interactive_elements) {
        setNocaMeta(`${res.state.title || state.goURL} · ${res.state.interactive_elements.slice(0, 260)}`);
      }
    } catch (err: any) {
      setNocaErr(err?.message || String(err));
    } finally {
      setNocaLoading(false);
    }
  };

  const wakeChromium = async () => {
    const fm = (window as any).flymy;
    if (!fm?.wake) return;
    setNocaErr("Waking NVIDIA Chromium (:8001)... ~90s on cold start.");
    try {
      await fm.wake("noca_rpc");
    } catch (err: any) {
      setNocaErr(err?.message || String(err));
    }
  };

  const setGoURL = (url: string) => {
    const isValid = checkURL(url);

    if (isValid) {
      if (url.substring(0, 7) !== "http://" && url.substring(0, 8) !== "https://")
        url = `https://${url}`;
    } else if (url !== "") {
      url = `https://www.bing.com/search?q=${url}`;
    }

    setState({
      goURL: url,
      currentURL: url
    });
    if (url) {
      setNocaShot(null);
      void loadViaNvidiaChromium(url);
    } else {
      setNocaShot(null);
      setNocaErr(null);
    }
  };

  const pressURL = (e: React.KeyboardEvent) => {
    const keyCode = e.key;
    if (keyCode === "Enter") setGoURL((e.target as HTMLInputElement).value);
  };

  const buttonColor = state.goURL === "" ? "text-c-400" : "text-c-700";
  const grid = (width as number) < 640 ? "grid-cols-2" : "grid-cols-3";
  const hideLast = (width as number) < 640 ? "hidden" : "flex";

  return (
    <div className="w-full h-full">
      {/* browser topbar */}
      <div className={`h-10 grid ${grid} items-center bg-c-white`}>
        <div className="flex px-2">
          <button
            className={`safari-btn w-7 ${buttonColor}`}
            onClick={() => setGoURL("")}
          >
            <span className="i-jam:chevron-left text-xl" />
          </button>
          <button className="safari-btn w-7 text-c-400">
            <span className="i-jam:chevron-right text-xl" />
          </button>
          <button className="safari-btn w-9 ml-3 text-c-700">
            <span className="i-bi:layout-sidebar text-sm" />
          </button>
        </div>
        <div className="hstack space-x-2 px-2">
          <button className="safari-btn w-9 -ml-10 text-c-400">
            <span className="i-fa-solid:shield-alt text-sm" />
          </button>
          <input
            type="text"
            data-vc-label="Safari address bar"
            value={state.currentURL}
            onChange={(e) => setState({ ...state, currentURL: e.target.value })}
            onKeyDown={pressURL}
            className="h-6 w-full p-2 rounded font-normal no-outline text-sm text-center text-c-500 bg-c-200"
            border="2 transparent focus:blue-400 dark:focus:blue-500"
            placeholder="Search or enter website name"
          />
        </div>
        <div className={`${hideLast} justify-end space-x-2 px-2`}>
          <button className={`safari-btn w-9 ${buttonColor}`}>
            <span className="i-ion:share-outline" />
          </button>
          <button className="safari-btn w-9 text-c-700">
            <span className="i-ion:copy-outline" />
          </button>
        </div>
      </div>

      {/* browser content */}
      {wifi ? (
        state.goURL === "" ? (
          <NavPage setGoURL={setGoURL} width={width as number} />
        ) : (
          <div className="safari-content w-full h-[calc(100%-2.5rem)] bg-white dark:bg-[#11141c] text-[#1d1d1f] dark:text-[#f5f5f7] flex flex-col overflow-hidden">
            <div className="px-3 py-1.5 bg-black/5 dark:bg-white/5 border-b border-black/10 dark:border-white/10 flex items-center justify-between gap-2 text-xs shrink-0 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full ${nocaShot ? "bg-emerald-500" : nocaLoading ? "bg-amber-400 animate-pulse" : "bg-slate-400"}`} />
                <span className="font-semibold truncate">
                  {nocaShot ? "NVIDIA Chromium :8001 Live" : nocaLoading ? `Loading ${state.goURL} in Chromium...` : state.goURL}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {nocaShot && (
                  <>
                    <input
                      type="text"
                      value={clickIdx}
                      onChange={(e) => setClickIdx(e.target.value)}
                      placeholder="DOM idx"
                      className="w-16 px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 text-xs outline-none"
                    />
                    <button
                      type="button"
                      onClick={clickChromiumElement}
                      disabled={nocaLoading}
                      className="px-2 py-0.5 rounded bg-emerald-600 text-white font-medium cursor-pointer"
                    >
                      Click
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void loadViaNvidiaChromium(state.goURL)}
                  disabled={nocaLoading}
                  className="px-2 py-0.5 rounded bg-black/10 dark:bg-white/10 font-medium cursor-pointer"
                >
                  Reload
                </button>
                {!nocaShot && (
                  <button
                    type="button"
                    onClick={wakeChromium}
                    className="px-2 py-0.5 rounded bg-[#76b900] text-black font-semibold cursor-pointer"
                  >
                    Wake Chromium
                  </button>
                )}
              </div>
            </div>

            {nocaShot ? (
              <div className="flex-1 overflow-auto bg-black relative">
                <img src={nocaShot} alt="NVIDIA Chromium Live Render" className="w-full h-auto block" />
                {nocaMeta && (
                  <div className="p-2 text-[11px] font-mono bg-black/85 text-slate-300 border-t border-white/10 whitespace-pre-wrap">
                    {nocaMeta}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 p-8 flex flex-col items-center justify-center text-center space-y-4">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#76b900] to-emerald-600 flex items-center justify-center text-black text-2xl font-bold shadow-lg">
                  N
                </div>
                <div className="text-lg font-semibold">{state.goURL}</div>
                <p className="text-xs opacity-75 max-w-md">
                  {nocaErr || (nocaLoading ? "Rendering live webpage in NVIDIA controllers/browser_controller (:8001)..." : "Wake NVIDIA Chromium (:8001) to render live websites inside macOS Safari.")}
                </p>
                <div className="flex space-x-2">
                  <button
                    type="button"
                    onClick={wakeChromium}
                    className="px-4 py-1.5 rounded-lg bg-[#76b900] text-black text-xs font-bold cursor-pointer"
                  >
                    Wake Real Chromium (:8001)
                  </button>
                  <button
                    type="button"
                    data-vc-label="Safari Back"
                    onClick={() => setGoURL("")}
                    className="px-4 py-1.5 rounded-lg bg-black/10 dark:bg-white/10 text-xs font-medium cursor-pointer"
                  >
                    Back
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      ) : (
        <NoInternetPage />
      )}
    </div>
  );
};

export default Safari;
