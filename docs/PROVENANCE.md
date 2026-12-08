# Provenance and research references

## Project authorship

The safety-session and MCP bridge began as a project-specific prototype prepared with OpenAI Codex for the repository owner. It was then deployed, tested and extended by the collaborators known in the project as 小月 and 洄遇. The continuous mode and multi-channel room commands were refined through attended tests on the owner's account and devices.

## Protocol source

The room join/control frame shapes and the `85-*` channel command templates were taken from the `fenhin_ctrl_full` toolkit supplied within this project and validated only against the owner's authorized room. Before any public release, the toolkit author/maintainer should confirm that these protocol notes may be redistributed.

## Research references (ideas, not copied source)

- `vickyldr/svakom-ble-ai` — SL278H BLE research, FFE1 and keepalive behavior. The current room bridge does not include that repository's direct-BLE implementation.
- `VITASID57/ai-toy-hub` — architectural and safety-stop reference. The current room bridge does not include source copied from that repository.
- `Supabase_TOY控制.pdf` — command-state and safety design reference. The current bridge does not use its Supabase/Windows architecture.
- `toy-ble-tutorial.pdf` — direct BLE/Web Bluetooth/iOS research reference. The current bridge does not use its FFE1 direct-BLE route.
- Apple Core Bluetooth and iOS background-execution documentation — consulted for the separate native-relay investigation, not used by this server-only room bridge.

The two PDF documents are not redistributed in this repository because no explicit redistribution license was identified.

## Public-release checklist

1. Confirm permission/provenance for the room protocol notes and command templates.
2. Choose an explicit license with the repository owner.
3. Retain this provenance file and add any required third-party notices.
4. Run secret scanning over the complete Git history.
5. Re-test safety limits, lease expiry, stop failure and server shutdown on an attended device.
6. Review the official service terms before publication.
