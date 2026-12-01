import { ImageResponse } from "next/og";

export const alt =
  "Safe Inspector — read-only transaction intelligence for Safe accounts";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          alignItems: "center",
          background:
            "radial-gradient(circle at 75% 20%, #17664c 0%, #07110e 48%, #030806 100%)",
          color: "#f1fff8",
          display: "flex",
          height: "100%",
          justifyContent: "center",
          padding: "72px",
          width: "100%",
        }}
      >
        <div
          style={{
            border: "1px solid rgba(139, 255, 199, 0.35)",
            borderRadius: "32px",
            display: "flex",
            flexDirection: "column",
            gap: "28px",
            padding: "56px 64px",
            width: "100%",
          }}
        >
          <div
            style={{
              color: "#8bffc7",
              display: "flex",
              fontSize: 26,
              fontWeight: 700,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
            }}
          >
            Read-only by design
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 76,
              fontWeight: 750,
              letterSpacing: "-0.04em",
              lineHeight: 1,
            }}
          >
            Safe Inspector
          </div>
          <div
            style={{
              color: "#c5d8cf",
              display: "flex",
              fontSize: 34,
              lineHeight: 1.3,
            }}
          >
            Understand every Safe transaction before it becomes final.
          </div>
        </div>
      </div>
    ),
    size,
  );
}
