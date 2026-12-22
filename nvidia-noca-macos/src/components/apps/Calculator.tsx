import React, { useState } from "react";

type Op = "+" | "-" | "×" | "÷" | null;

export default function Calculator() {
  const [display, setDisplay] = useState<string>("0");
  const [expr, setExpr] = useState<string>("");
  const [acc, setAcc] = useState<number | null>(null);
  const [op, setOp] = useState<Op>(null);
  const [fresh, setFresh] = useState<boolean>(true);

  const compute = (a: number, b: number, operator: Op): number => {
    if (operator === "+") return a + b;
    if (operator === "-") return a - b;
    if (operator === "×") return a * b;
    if (operator === "÷") return b === 0 ? NaN : a / b;
    return b;
  };

  const formatNum = (n: number): string => {
    if (!Number.isFinite(n)) return "Error";
    const s = Number(n.toPrecision(12)).toString();
    return s;
  };

  const pressDigit = (d: string) => {
    if (display === "Error") {
      setDisplay(d === "." ? "0." : d);
      setExpr("");
      setAcc(null);
      setOp(null);
      setFresh(false);
      return;
    }
    if (fresh) {
      setDisplay(d === "." ? "0." : d);
      setFresh(false);
      return;
    }
    if (d === "." && display.includes(".")) return;
    setDisplay(display === "0" && d !== "." ? d : display + d);
  };

  const pressClear = () => {
    setDisplay("0");
    setExpr("");
    setAcc(null);
    setOp(null);
    setFresh(true);
  };

  const pressSign = () => {
    const val = parseFloat(display);
    if (!Number.isNaN(val)) setDisplay(formatNum(-val));
  };

  const pressPercent = () => {
    const val = parseFloat(display);
    if (!Number.isNaN(val)) setDisplay(formatNum(val / 100));
  };

  const pressOp = (nextOp: Op) => {
    const cur = parseFloat(display);
    if (Number.isNaN(cur)) return;
    if (acc !== null && op && !fresh) {
      const res = compute(acc, cur, op);
      setAcc(res);
      setDisplay(formatNum(res));
      setExpr(`${formatNum(res)} ${nextOp}`);
    } else {
      setAcc(cur);
      setExpr(`${formatNum(cur)} ${nextOp}`);
    }
    setOp(nextOp);
    setFresh(true);
  };

  const pressEquals = () => {
    if (acc === null || !op) return;
    const cur = parseFloat(display);
    const res = compute(acc, cur, op);
    const out = formatNum(res);
    setExpr(`${formatNum(acc)} ${op} ${formatNum(cur)} =`);
    setDisplay(out);
    setAcc(null);
    setOp(null);
    setFresh(true);
  };

  const keys: Array<{
    text: string;
    label: string;
    kind: "fn" | "num" | "op";
    span?: number;
    onClick: () => void;
  }> = [
    { text: "AC", label: "Calc AC", kind: "fn", onClick: pressClear },
    { text: "+/-", label: "Calc sign", kind: "fn", onClick: pressSign },
    { text: "%", label: "Calc percent", kind: "fn", onClick: pressPercent },
    { text: "÷", label: "Calc divide", kind: "op", onClick: () => pressOp("÷") },

    { text: "7", label: "Calc 7", kind: "num", onClick: () => pressDigit("7") },
    { text: "8", label: "Calc 8", kind: "num", onClick: () => pressDigit("8") },
    { text: "9", label: "Calc 9", kind: "num", onClick: () => pressDigit("9") },
    { text: "×", label: "Calc x", kind: "op", onClick: () => pressOp("×") },

    { text: "4", label: "Calc 4", kind: "num", onClick: () => pressDigit("4") },
    { text: "5", label: "Calc 5", kind: "num", onClick: () => pressDigit("5") },
    { text: "6", label: "Calc 6", kind: "num", onClick: () => pressDigit("6") },
    { text: "-", label: "Calc minus", kind: "op", onClick: () => pressOp("-") },

    { text: "1", label: "Calc 1", kind: "num", onClick: () => pressDigit("1") },
    { text: "2", label: "Calc 2", kind: "num", onClick: () => pressDigit("2") },
    { text: "3", label: "Calc 3", kind: "num", onClick: () => pressDigit("3") },
    { text: "+", label: "Calc plus", kind: "op", onClick: () => pressOp("+") },

    { text: "0", label: "Calc 0", kind: "num", span: 2, onClick: () => pressDigit("0") },
    { text: ".", label: "Calc dot", kind: "num", onClick: () => pressDigit(".") },
    { text: "=", label: "Calc =", kind: "op", onClick: pressEquals }
  ];

  return (
    <div
      id="macos-calc-app"
      className="w-full h-full flex flex-col bg-[#1c1c1e] text-white select-none"
    >
      {/* Display */}
      <div className="px-4 pt-3 pb-2 flex flex-col items-end justify-end min-h-[84px] bg-[#1c1c1e]">
        <div
          id="macos-calc-expr"
          className="text-xs text-white/50 h-4 truncate max-w-full font-mono"
        >
          {expr}
        </div>
        <div
          id="macos-calc-display"
          data-vc-calc-value={display}
          className="text-4xl font-light tracking-tight truncate max-w-full"
        >
          {display}
        </div>
      </div>

      {/* Keypad */}
      <div className="flex-1 grid grid-cols-4 gap-[1px] bg-[#121214] p-[1px]">
        {keys.map((k) => {
          const bg =
            k.kind === "op"
              ? op === k.text && fresh
                ? "bg-white text-[#ff9f0a]"
                : "bg-[#ff9f0a] hover:bg-[#ffb340] text-white"
              : k.kind === "fn"
                ? "bg-[#3a3a3c] hover:bg-[#4a4a4e] text-white"
                : "bg-[#505054] hover:bg-[#636368] text-white";
          return (
            <button
              key={k.label}
              type="button"
              data-vc-label={k.label}
              onClick={k.onClick}
              className={`${bg} ${
                k.span === 2 ? "col-span-2 text-left pl-6" : "text-center"
              } text-xl font-normal flex items-center ${
                k.span === 2 ? "justify-start" : "justify-center"
              } active:opacity-80 transition cursor-pointer`}
            >
              {k.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}
