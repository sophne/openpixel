// The agent landing pages (/agents and /agents/[slug]): one per agent on the home page's agent cards, each written
// for what people search about that agent (keyword data: DataForSEO, Google US, December 2026), plus the icons
// those cards and pages share.
//
// Setup steps follow the app's own Agents page (desktop/src/library/agentSteps.tsx) with the Mac's fixed path;
// on Windows and Linux the app's Agents page gives the exact command for that computer.

import type { featureArt } from "@/lib/feature-art";
import type { Faq } from "@/lib/faq";
import { MAC_CURSOR_LINK, MAC_MCP_JSON, mcpCommand } from "@/lib/agents";

export type ArtName = keyof typeof featureArt;

/** One step of a setup: what to do, and a command to run or text to paste. */
export type Step = { text: string; code?: string; file?: boolean; link?: { href: string; label: string } };

export type AgentPage = {
  /** "" for the overview at /agents. */
  slug: string;
  name: string;
  /** The home page card's icon: a dark Dock tile, with the agent's mark drawn on top when it has no Mac app. */
  icon: { src: string; mark?: string; markClass?: string; sparkle?: boolean };
  title: string;
  description: string;
  keywords: string[];
  /** The headline: the white part, then the grey part. */
  lead: string;
  rest: string;
  intro: string;
  steps: Step[];
  /** Under the steps: where the setup comes from, or what to check. */
  stepsNote?: string;
  prompts: { art: ArtName; text: string }[];
  why: { title: string; text: string }[];
  faq: Faq[];
};

const MAC = mcpCommand("mac");
const MAC_EXE = MAC.replace(/ --mcp$/, "");

const PLATFORMS_NOTE =
  "Shown for the Mac. On Windows and Linux the Agents page in OpenPixel gives the same steps with the path on your computer.";

/** What OpenPixel brings to every agent, worded per page so no two read the same. */
const why = (name: string): AgentPage["why"] => [
  {
    title: "Real pixels, not a filter",
    text: `${name} places every pixel on an exact grid with a small palette, so the result is pixel art you can keep editing, not a blurry picture that only looks like it.`,
  },
  {
    title: "It checks its own work",
    text: `After each change ${name} gets a score and a list of problems back, renders the art from every angle and fixes what looks off before you ask.`,
  },
  {
    title: "Ready for your game",
    text: "Export PNGs, sprite sheets with Godot and Phaser data, animated GIFs, MagicaVoxel .vox and OBJ, or keep going by hand on the same canvas.",
  },
];

export const AGENT_PAGES: AgentPage[] = [
  {
    slug: "claude",
    name: "Claude",
    icon: { src: "/dock/claude.png" },
    title: "Can Claude make images? Pixel art in Claude",
    description:
      "Claude can draw real pixel art with OpenPixel, the free pixel editor with an MCP server. Connect it to the Claude desktop app and ask for sprites, animations and voxel models.",
    keywords: [
      "can claude make images",
      "can claude generate images",
      "does claude generate images",
      "claude image generation",
      "claude image generator",
      "claude pixel art",
      "pixel art in claude",
      "claude desktop mcp",
    ],
    lead: "Pixel art in Claude.",
    rest: "Ask for a sprite, watch it draw.",
    intro:
      "Claude works in text and code rather than painting pictures. Connect OpenPixel and it can make images anyway: real pixel art, placed pixel by pixel on a canvas you can see and edit.",
    steps: [
      {
        text: "In the Claude desktop app, open Settings → Developer → Edit Config. That opens claude_desktop_config.json.",
      },
      { text: "Add OpenPixel under mcpServers, next to any servers already there:", code: MAC_MCP_JSON, file: true },
      { text: "Quit and reopen Claude. OpenPixel's tools show up in the tools menu of the message box." },
    ],
    stepsNote: PLATFORMS_NOTE,
    prompts: [
      { art: "chest", text: "Draw a 32×32 treasure chest, then review it and fix anything that looks off" },
      { art: "potion", text: "Make a set of three potion icons in one palette: health, mana and poison" },
      { art: "house", text: "Build a small voxel house with a red roof and render it in isometric" },
    ],
    why: why("Claude"),
    faq: [
      {
        q: "Can Claude make images?",
        a: "Claude answers in text and code rather than painting pictures the way an image model does. With OpenPixel connected over MCP it can make pixel art: it places each pixel on a canvas, checks the result and fixes it, and you get a real image file at the end.",
      },
      {
        q: "How do I connect OpenPixel to Claude?",
        a: "Install OpenPixel, then add it to the Claude desktop app under Settings → Developer → Edit Config and restart Claude. The Agents page in OpenPixel shows the exact settings for your computer.",
      },
      {
        q: "Does it work with my Claude subscription?",
        a: "Yes. The Claude desktop app uses your own plan, and OpenPixel's Agent Chat can run Claude on your subscription too, without an API key. OpenPixel itself is free.",
      },
      {
        q: "What can Claude make in OpenPixel?",
        a: "Sprites, icons, tiles, animations with several frames, sprite sheets and 3D voxel models. Ask in plain words, and keep editing any pixel by hand afterwards.",
      },
    ],
  },
  {
    slug: "claude-code",
    name: "Claude Code",
    icon: { src: "/dock/claudecode.png", mark: "/agents/claudecode-color.svg" },
    title: "Claude Code MCP for pixel art and game sprites",
    description:
      "Add OpenPixel to Claude Code with one command and let it draw pixel art, sprite sheets and voxel models for your game, right from your project. Free and open source.",
    keywords: [
      "claude code mcp",
      "claude code image generation",
      "claude code game development",
      "claude code game",
      "claude code pixel art",
      "claude code sprites",
    ],
    lead: "Pixel art in Claude Code.",
    rest: "Sprites right next to your code.",
    intro:
      "Add OpenPixel's MCP server to Claude Code with one command. It can then draw sprites, animate them and export sprite sheets straight into your project, while you watch on the canvas.",
    steps: [
      {
        text: "Run this once in Terminal. It adds OpenPixel for all your projects:",
        code: `claude mcp add --scope user openpixel -- ${MAC}`,
      },
      { text: "Check it with claude mcp list, or type /mcp inside Claude Code." },
    ],
    stepsNote: PLATFORMS_NOTE,
    prompts: [
      { art: "slime", text: "Animate a bouncing slime in 6 frames and export it to assets/ as a sprite sheet" },
      { art: "coin", text: "Draw a spinning coin, 8 frames at 16×16, and add it to the Godot project" },
      { art: "sword", text: "Make 32×32 icons for every item in items.json, in one palette" },
    ],
    why: why("Claude Code"),
    faq: [
      {
        q: "How do I add an MCP server to Claude Code?",
        a: "Run claude mcp add with a name and the command that starts the server. For OpenPixel that is one line (shown above), and --scope user makes it available in all your projects. Check it with claude mcp list.",
      },
      {
        q: "Can Claude Code generate images?",
        a: "Not on its own: it writes code and text. With OpenPixel connected it can draw pixel art and voxel models, render them, review them and export PNGs, GIFs and sprite sheets into your project.",
      },
      {
        q: "Does it work without a window, in CI?",
        a: "Yes. Start openpixel with --mcp --headless and it runs without a window, so Claude Code and your scripts can build, review and export art in a terminal or a CI job.",
      },
      {
        q: "Which game engines does it work with?",
        a: "Any engine that reads PNGs. Sprite sheets come with Aseprite-style JSON for Phaser and PixiJS and a SpriteFrames file for Godot 4; voxel models export as MagicaVoxel .vox and OBJ.",
      },
    ],
  },
  {
    slug: "grok",
    name: "Grok",
    icon: { src: "/dock/grok.png" },
    title: "Can Grok generate images? Pixel art with Grok",
    description:
      "Grok can draw real pixel art in OpenPixel, the free pixel editor with an MCP server: sprites, animations and voxel models on a canvas you can edit pixel by pixel.",
    keywords: ["can grok generate images", "grok image generation", "grok pixel art", "pixel art grok", "grok mcp"],
    lead: "Pixel art with Grok.",
    rest: "Real pixels you can edit.",
    intro:
      "Grok's image generation paints a picture in one go. Connected to OpenPixel it draws pixel art instead: every pixel on a grid, in your palette, ready to edit and export for a game.",
    steps: [
      {
        text: "Grok reaches tools on your computer over the internet, as a remote MCP server. Start OpenPixel's web server in Terminal. It prints an address with a secret part:",
        code: `${MAC_EXE} --mcp-http 8765`,
      },
      {
        text: "Make that port reachable with a tunnel you trust, for example Cloudflare's free quick tunnel:",
        code: "cloudflared tunnel --url http://127.0.0.1:8765",
      },
      {
        text: "Add the tunnel's https address, followed by the /mcp/… path OpenPixel printed, as a remote MCP server in Grok.",
      },
    ],
    stepsNote:
      "Where remote MCP servers are added depends on your Grok version and plan, so check xAI's documentation. Anyone with the full address can edit your open file: keep it private and stop the tunnel when you're done.",
    prompts: [
      { art: "ghost", text: "Draw a 24×24 ghost with a 4-frame float animation" },
      { art: "crystal", text: "Make a glowing crystal in three sizes for a cave level" },
      { art: "heart", text: "Draw full, half and empty hearts for a health bar, 16×16 each" },
    ],
    why: why("Grok"),
    faq: [
      {
        q: "Can Grok generate images?",
        a: "Yes, Grok can generate pictures with its image model. Those are painted all at once, so pixel art from it is often blurry, off-grid and hard to edit. Connected to OpenPixel, Grok places real pixels on a grid instead, and you can change any of them.",
      },
      {
        q: "How does Grok connect to OpenPixel?",
        a: "Over MCP. OpenPixel runs a small MCP server on your computer; agents that reach tools over the internet, such as web chats, connect to it through a tunnel you start. The Agents page in OpenPixel walks you through it.",
      },
      {
        q: "Is it safe to open a tunnel?",
        a: "The address has a secret part, and only the file you have open can be changed; files can only be opened and saved in the OpenPixel folder of your Documents. Keep the address private and stop the tunnel when you're done.",
      },
    ],
  },
  {
    slug: "codex",
    name: "Codex",
    icon: { src: "/dock/codex.png", mark: "/dock/codex-mark.svg", markClass: "wide" },
    title: "Codex MCP for pixel art: game sprites with Codex",
    description:
      "Add OpenPixel to OpenAI's Codex with one command and let it draw pixel art, animations and sprite sheets on your ChatGPT plan. Free, open source, works in the CLI, IDE and app.",
    keywords: [
      "codex mcp",
      "can codex generate images",
      "codex pixel art",
      "codex image generation",
      "chatgpt pixel art",
    ],
    lead: "Pixel art with Codex.",
    rest: "On the ChatGPT plan you have.",
    intro:
      "Codex can draw pixel art once OpenPixel is added as an MCP server. One command, and it makes sprites, animations and sheets on a canvas you can watch, in the CLI, the IDE extension or the Codex app.",
    steps: [
      { text: "Add OpenPixel with one command in Terminal:", code: `codex mcp add openpixel -- ${MAC}` },
      {
        text: "Or add it to ~/.codex/config.toml yourself:",
        code: `[mcp_servers.openpixel]\ncommand = "${MAC_EXE}"\nargs = ["--mcp"]`,
        file: true,
      },
      { text: "Restart Codex. The CLI, the IDE extension and the Codex app all read this file." },
    ],
    stepsNote: PLATFORMS_NOTE,
    prompts: [
      { art: "campfire", text: "Make a 4-frame campfire that flickers at 120 ms a frame" },
      { art: "person", text: "Draw a 32×32 villager with a 4-direction walk cycle and export a sprite sheet" },
      { art: "mushroom", text: "Build a mushroom house out of voxels and save it as a MagicaVoxel file" },
    ],
    why: why("Codex"),
    faq: [
      {
        q: "How do I add an MCP server to Codex?",
        a: "Run codex mcp add with a name and the command that starts the server, or add an [mcp_servers] entry to ~/.codex/config.toml. The CLI, the IDE extension and the Codex app share that file.",
      },
      {
        q: "Can Codex generate images?",
        a: "Codex writes code rather than pictures. With OpenPixel connected it can draw pixel art and voxel models, review them and export PNGs, GIFs and sprite sheets.",
      },
      {
        q: "Do I need an API key?",
        a: "No. Codex runs on your ChatGPT plan, and OpenPixel's Agent Chat can use that same plan inside the editor. OpenPixel itself is free.",
      },
    ],
  },
  {
    slug: "cursor",
    name: "Cursor",
    icon: { src: "/dock/cursor.png" },
    title: "Cursor MCP for pixel art and game sprites",
    description:
      "Add OpenPixel to Cursor in one click and let its agent draw pixel art, animated sprites and sprite sheets for your game. Free and open source pixel editor with an MCP server.",
    keywords: ["cursor mcp", "cursor pixel art", "cursor image generation", "cursor mcp server", "cursor game sprites"],
    lead: "Pixel art in Cursor.",
    rest: "Sprites from your editor's agent.",
    intro:
      "Add OpenPixel to Cursor in one click and its agent can draw the art your code needs: sprites, icons, tiles and animations, saved straight into your project.",
    steps: [
      {
        text: "Click Add to Cursor, or open Cursor Settings → Tools & MCP → New MCP server.",
        link: { href: MAC_CURSOR_LINK, label: "Add to Cursor" },
      },
      { text: "Or paste this into ~/.cursor/mcp.json:", code: MAC_MCP_JSON, file: true },
      { text: "Turn the openpixel server on in Cursor's MCP settings if it isn't already." },
    ],
    stepsNote: PLATFORMS_NOTE,
    prompts: [
      { art: "appletree", text: "Draw a 32×32 apple tree tile that matches the grass in tiles.png" },
      { art: "sword", text: "Make a sword, an axe and a bow icon at 16×16 for the inventory" },
      { art: "chest3d", text: "Turn the chest sprite into a voxel model and export it as OBJ" },
    ],
    why: why("Cursor"),
    faq: [
      {
        q: "How do I add an MCP server to Cursor?",
        a: "Open Cursor Settings → Tools & MCP → New MCP server, or edit ~/.cursor/mcp.json. For OpenPixel there is also a one-click Add to Cursor link on this page and in the app.",
      },
      {
        q: "Can Cursor generate images?",
        a: "Cursor's agent writes code. With OpenPixel it can draw pixel art and voxel models, check them and export PNGs, GIFs and sprite sheets into your project.",
      },
      {
        q: "Does it use my Cursor plan?",
        a: "Yes. Cursor runs on your own plan, and OpenPixel's Agent Chat can use Cursor inside the editor too. OpenPixel itself is free.",
      },
    ],
  },
  {
    slug: "openclaw",
    name: "OpenClaw",
    icon: { src: "/dock/openclaw.png", mark: "/agents/openclaw-color.svg" },
    title: "OpenClaw MCP for pixel art: draw with OpenClaw",
    description:
      "Give OpenClaw a pixel art skill: add OpenPixel's MCP server and it draws sprites, animations and voxel models on a canvas you can edit. Free and open source.",
    keywords: ["openclaw mcp", "openclaw skills", "openclaw image generation", "openclaw pixel art"],
    lead: "Pixel art with OpenClaw.",
    rest: "A new skill for your agent.",
    intro:
      "OpenClaw can draw once OpenPixel is one of its MCP servers. Ask from any chat it runs in, and it makes sprites, animations and voxel models on your computer, ready to edit.",
    steps: [
      {
        text: "OpenClaw reaches MCP servers through its MCP support (the mcporter tool). Add a server named openpixel that runs:",
        code: MAC,
      },
      { text: "Most MCP settings files take this shape:", code: MAC_MCP_JSON, file: true },
    ],
    stepsNote:
      "Where this goes depends on your OpenClaw version, so check OpenClaw's MCP documentation. OpenPixel looks in ~/.openclaw/openclaw.json and ~/.mcporter/mcporter.json to show the connection on its Agents page.",
    prompts: [
      { art: "slime", text: "Draw a green slime enemy and send me the GIF" },
      { art: "coin", text: "Make a 16×16 coin and a gem for my game's shop" },
      { art: "voxtree", text: "Build a voxel tree and render it from the front, side and top" },
    ],
    why: why("OpenClaw"),
    faq: [
      {
        q: "How do I add an MCP server to OpenClaw?",
        a: "OpenClaw connects to MCP servers through its MCP support (mcporter). Add a server named openpixel that runs the command above; the exact file depends on your OpenClaw version.",
      },
      {
        q: "Can OpenClaw generate images?",
        a: "With OpenPixel it can make pixel art: it places each pixel on a grid, reviews the result and exports PNGs, GIFs, sprite sheets and voxel models you can open and edit.",
      },
      {
        q: "Does OpenClaw need to run on the same computer?",
        a: "The usual set-up runs OpenPixel's MCP server on the computer OpenClaw runs on. OpenPixel can also serve MCP over HTTP for agents that connect from elsewhere, through a tunnel you start.",
      },
    ],
  },
  {
    slug: "hermes-agent",
    name: "Hermes Agent",
    icon: { src: "/dock/hermes.png" },
    title: "Hermes Agent MCP for pixel art and sprites",
    description:
      "Add OpenPixel to Hermes Agent's MCP servers and it can draw pixel art, animated sprites and voxel models on a canvas you can edit. Free and open source.",
    keywords: ["hermes agent mcp", "hermes agent skills", "hermes agent image generation", "hermes agent pixel art"],
    lead: "Pixel art with Hermes Agent.",
    rest: "Add it once, ask any time.",
    intro:
      "Hermes Agent can draw pixel art once OpenPixel is one of its MCP servers. Add a few lines to its config, restart it, and ask for sprites, animations and voxel models.",
    steps: [
      {
        text: "Add OpenPixel to ~/.hermes/config.yaml:",
        code: `mcp_servers:\n  openpixel:\n    command: "${MAC_EXE}"\n    args: ["--mcp"]`,
        file: true,
      },
      { text: "Restart Hermes so it loads the new server." },
    ],
    stepsNote:
      "Hermes Agent changes quickly: if this key has moved, see the MCP section of its documentation. The command and argument stay the same.",
    prompts: [
      { art: "potion", text: "Draw a 16×16 potion icon every morning in a new colour and save it" },
      { art: "campfire", text: "Make a campfire animation and export it as a GIF" },
      { art: "crystal", text: "Make a crystal in three colours, then review the set side by side" },
    ],
    why: why("Hermes Agent"),
    faq: [
      {
        q: "How do I add an MCP server to Hermes Agent?",
        a: "Add an entry under mcp_servers in ~/.hermes/config.yaml with the command that starts the server, then restart Hermes. For OpenPixel the entry is shown above.",
      },
      {
        q: "Can Hermes Agent generate images?",
        a: "With OpenPixel it can make pixel art and voxel models: drawn pixel by pixel, reviewed, and exported as PNG, GIF, sprite sheet or .vox.",
      },
      {
        q: "Is OpenPixel a Hermes Agent skill?",
        a: "It works like one: OpenPixel adds more than 60 tools over MCP, from drawing pixels and voxels to reviewing a model and every export. Hermes picks them up when it starts.",
      },
    ],
  },
  {
    slug: "",
    name: "Any agent",
    icon: { src: "/dock/tile.png", sparkle: true },
    title: "AI pixel art with any agent: a free MCP pixel editor",
    description:
      "Make AI pixel art with the agent you already use: Claude, Codex, Cursor, Grok and any other MCP client draw real sprites, animations and sprite sheets in OpenPixel. Free and open source.",
    keywords: [
      "ai pixel art generator",
      "pixel art ai",
      "ai pixel art",
      "ai sprite generator",
      "ai sprite sheet generator",
      "ai game asset generator",
      "pixel art mcp",
      "mcp pixel art",
    ],
    lead: "AI pixel art,",
    rest: "drawn by your own agent.",
    intro:
      "OpenPixel is a free pixel and voxel editor with an MCP server built in. Any agent that speaks MCP can draw on its canvas: real pixels on a grid, reviewed and fixed, ready for your game.",
    steps: [
      { text: "Every MCP client starts OpenPixel with the same command:", code: MAC },
      { text: "Apps with a settings file take this shape:", code: MAC_MCP_JSON, file: true },
      {
        text: "Agents that reach tools over the internet connect through OpenPixel's MCP over HTTP:",
        code: `${MAC_EXE} --mcp-http 8765`,
      },
    ],
    stepsNote: `${PLATFORMS_NOTE} It also has a guide for GitHub Copilot, Gemini CLI, Windsurf, Cline, Kiro, opencode, Goose and LM Studio.`,
    prompts: [
      { art: "chest", text: "Draw a 32×32 treasure chest, then review it and fix anything that looks off" },
      { art: "slime", text: "Animate a bouncing slime in 6 frames and export it as a sprite sheet" },
      { art: "mushroom", text: "Build a mushroom house out of voxels and save it as a MagicaVoxel file" },
    ],
    why: why("Your agent"),
    faq: [
      {
        q: "What is the best AI pixel art generator?",
        a: "Image generators paint a picture that only looks like pixel art: the pixels are uneven, off-grid and full of stray colours. An agent drawing in OpenPixel places real pixels on a grid with a small palette, checks its work and lets you edit every pixel, so the result works in a game.",
      },
      {
        q: "Which agents work with OpenPixel?",
        a: "Claude, Claude Code, Codex, Cursor, Grok, OpenClaw, Hermes Agent, GitHub Copilot, Gemini CLI, Windsurf, Cline, Kiro, opencode, Goose, LM Studio and any other app that speaks MCP. ChatGPT and other web chats connect through MCP over HTTP.",
      },
      {
        q: "Can an AI make sprite sheets?",
        a: "Yes. Agents draw every frame on OpenPixel's canvas and export a sprite sheet with Aseprite-style JSON for Phaser and PixiJS or a SpriteFrames file for Godot, plus animated GIFs.",
      },
      {
        q: "Is it free?",
        a: "OpenPixel is free and open source, for Mac, Windows and Linux. Agents run on your own plan, such as a Claude or ChatGPT subscription, with no API key needed.",
      },
    ],
  },
];

export const agentPage = (slug: string) => AGENT_PAGES.find((a) => a.slug === slug);
export const agentHref = (a: AgentPage) => (a.slug ? `/agents/${a.slug}` : "/agents");
