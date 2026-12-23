import { memo } from "react";
import { Database } from "lucide-react";

export function StrandMark() {
  return (
    <svg
      className="logo"
      viewBox="0 0 36 38"
      fill="none"
      stroke="currentColor"
      strokeWidth="4"
      aria-hidden="true"
    >
      <path d="M34 4H13L4 15l18 6-9 11H2" />
      <path d="M34 6H23l-9 11 18 6-9 11H2" />
    </svg>
  );
}

const indices = (n: number) => Array.from({ length: n }, (_, i) => i);
const rays = [-1.06, -0.69, -0.42, -0.21, -0.05, 0.1, 0.32, 0.54, 0.82, 1.18];

// The two halves share a centre, but have different bends and lit junctions.
// Each path runs from the outer edge in, so a dash travels toward the database.
function WebHalf({ side }: { side: number }) {
  const lights = side === 1 ? [23, 56, 76, 39, 69, 88] : [33, 64, 26, 48, 58, 87];
  function point(i: number, t: number) {
    const sway = Math.sin(i * 9 + side * 1.4);
    return [
      520 * (0.05 + t * 1.03),
      (rays[i] * (0.22 + 0.82 * t * t) + 0.1 * Math.sin(t * 5 + side * 0.6) + sway * 0.049 * t) *
        152,
    ];
  }
  return (
    <g transform={`scale(${side} 1)`} fill="none">
      {rays.map((angle, i) => {
        let prev = point(i, 1);
        let path = "M" + prev;
        for (let j = 8; j >= 0; j--) {
          const next = point(i, j / 9);
          path += `Q${(prev[0] + next[0]) / 2} ${(prev[1] + next[1]) / 2 + 3} ${next}`;
          prev = next;
        }
        return (
          <g key={i}>
            <path
              d={path}
              stroke={i % 3 ? "#828ab3" : "#ff3e59"}
              strokeWidth=".8"
              opacity={0.12 + 0.27 * (1 - Math.abs(angle))}
            />
            <path
              d={path}
              className="signal"
              pathLength="100"
              strokeDasharray="16 120"
              stroke="#ff6571"
              strokeWidth="1.4"
              style={{ animationDelay: (i % 5) * 0.075 + "s" }}
            />
          </g>
        );
      })}
      {indices(10).map((n) => {
        const j = n + 1;
        const nodes = rays.map((_, i) =>
          point(i, (j + 0.32 * Math.sin(i * 7 + side + j * 0.65)) / 10),
        );
        return nodes.map(([x, y], i) => {
          const prev = nodes[i - 1];
          const lit = lights.includes(i * 10 + j);
          return (
            <g key={i}>
              {prev && (
                <path
                  d={`M${prev}Q${(prev[0] + x) / 2 - 14} ${(prev[1] + y) / 2} ${x} ${y}`}
                  stroke="#888eab"
                  strokeWidth=".7"
                  opacity={0.12 + 0.14 * Math.cos(i / 3 - 1.5)}
                />
              )}
              {lit && <circle cx={x} cy={y} r="10" fill="url(#halo)" />}
              <circle
                cx={x}
                cy={y}
                r={lit ? 1.8 : 1.25}
                fill={lit ? "#ffc0bc" : "#acc0f2"}
                opacity={lit ? 1 : 0.45}
              />
            </g>
          );
        });
      })}
    </g>
  );
}

// Keep the illustration static between renders, including while typing.
const Illustration = memo(function Illustration() {
  return (
    <>
      <svg className="mesh" viewBox="-520 -112 1040 224" preserveAspectRatio="none">
        <defs>
          <radialGradient id="halo">
            <stop stopColor="#ffc7cc" />
            <stop offset=".17" stopColor="#ff4662" stopOpacity=".67" />
            <stop offset=".49" stopColor="#ff344e" stopOpacity=".19" />
            <stop offset="1" stopColor="#ff254f" stopOpacity="0" />
          </radialGradient>
        </defs>
        <WebHalf side={-1} />
        <WebHalf side={1} />
      </svg>
      <svg className="core" viewBox="-130 -130 260 260">
        <defs>
          <linearGradient id="case">
            <stop stopColor="#ff5063" />
            <stop offset=".05" stopColor="#a4112e" />
            <stop offset=".23" stopColor="#58102b" />
            <stop offset=".53" stopColor="#200e22" />
            <stop offset=".84" stopColor="#370e25" />
            <stop offset=".96" stopColor="#a80d31" />
            <stop offset="1" stopColor="#ff5166" />
          </linearGradient>
          <linearGradient id="rim">
            <stop stopColor="#ff2b45" />
            <stop offset=".29" stopColor="#ffd4d2" />
            <stop offset=".58" stopColor="#ff405b" />
            <stop offset="1" stopColor="#e91838" />
          </linearGradient>
          <radialGradient id="lid">
            <stop stopColor="#fb354d" />
            <stop offset=".22" stopColor="#8b1129" />
            <stop offset=".78" stopColor="#3c0d21" />
            <stop offset="1" stopColor="#e82645" />
          </radialGradient>
          <radialGradient id="light">
            <stop stopColor="#ff102e" stopOpacity=".46" />
            <stop offset="1" stopColor="#ed1834" stopOpacity="0" />
          </radialGradient>
          <filter id="blur" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="3" />
          </filter>
        </defs>
        <circle r="118" fill="url(#light)" />
        <g className="rings" fill="none">
          <circle r="96" stroke="#fa5368" opacity=".25" />
          <circle r="80" stroke="#ebe7ff" opacity=".28" strokeDasharray="1 6" />
          <circle r="68" fill="#0f0c15" stroke="#fd4563" opacity=".92" />
          <circle
            r="87"
            stroke="#f83a54"
            strokeDasharray="56 17 5 43 2 21 10 120"
            strokeWidth="2"
          />
          {indices(96).map((i) => (
            <path
              key={i}
              transform={`rotate(${i * 3.75})`}
              stroke={i % 8 ? "#a04a60" : "#ffa49c"}
              opacity={i % 8 ? 0.58 : 1}
              d={i % 8 ? "M0 -99v-3" : "M0 -99v-9"}
            />
          ))}
        </g>
        <g className="stack">
          {[18, -5, -28].map((y) => (
            <g key={y} transform={`translate(0 ${y})`}>
              <ellipse
                cy="14"
                rx="42"
                ry="15"
                stroke="#ff002e"
                strokeWidth="7"
                filter="url(#blur)"
              />
              <path
                d="M-41 0a41 14 0 0 0 82 0v16a41 14 0 0 1-82 0Z"
                fill="url(#case)"
                stroke="url(#rim)"
                strokeWidth="1.5"
              />
              {indices(33).map((i) => {
                const x = i * 2.5 - 40;
                return (
                  <path
                    key={i}
                    stroke="#ff95a8"
                    strokeOpacity=".18"
                    strokeWidth=".6"
                    d={`M${x} ${14 * Math.sqrt(1 - (x / 41) ** 2)}v15`}
                  />
                );
              })}
              <ellipse rx="41" ry="14" fill="url(#lid)" stroke="url(#rim)" strokeWidth="1.7" />
              <path d="M-41 13a41 14 0 0 0 82 0" stroke="#ff3752" strokeWidth="1.6" fill="none" />
              <circle cx="26" cy="18" r="1.8" fill="#fff4db" />
              <circle cx="20" cy="19.3" r="1.3" fill="#ff4e61" />
            </g>
          ))}
          <g transform="translate(0 -28) scale(1 .34)" stroke="#ff8b94" fill="none">
            {[9, 18, 26, 33].map((r) => (
              <circle key={r} r={r} opacity=".66" />
            ))}
            <circle r="4" fill="#ffdacd" />
          </g>
        </g>
      </svg>
    </>
  );
});

export function StrandArt({ file }: { file: string }) {
  return (
    <div className={file ? "art importing" : "art"} aria-hidden="true">
      <Illustration />
      {file && (
        <div className="fly">
          <Database />
          <span>{file}</span>
        </div>
      )}
    </div>
  );
}
