// ng serve with --proxy-config only, as the App surface runs it (.claude/launch.json): /api goes to the hub beside
// it, on the port schematic gives that hub (PORT_HUB). The hub takes a change only from its own origin, so a
// request's Origin is made the hub's; X-CI and Fetch Metadata still keep other sites out.
const target = `http://127.0.0.1:${process.env.PORT_HUB ?? 4401}`;

export default {
  '/api': { target, changeOrigin: true, headers: { origin: target } },
};
