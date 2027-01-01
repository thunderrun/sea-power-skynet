# Managed bridge

`SeaPowerAi.PlayerBridge` is the live BepInEx plugin. It runs inside the Windows game process under Proton using Unity Mono / `net472`. Shared DTOs and their codec target `netstandard2.0` and carry no game references. The adapter performs native capture and applies orders on the game thread; networking, serialization and model inference never run there.

- **Build or install the live bridge for development:** follow the [isolated development setup](../docs/DEVELOPMENT.md#isolated-development-environment). Use the supported local game and BepInEx assemblies as references; they stay outside the repository. The solution build alone does not produce or deploy the live plugin.
- **Game-free checks:** see [Development](../docs/DEVELOPMENT.md#checks-and-ci).
- **Check a changed binding:** after the Release solution build, run the following locally with `SEA_POWER_GAME_DIR` set. It checks metadata against the supported assembly fingerprint without running the game or applying orders.

  ```sh
  dotnet run --project adapter/SeaPowerAi.Experiment.Tests -c Release --no-build -- \
    --verify-native-bindings "$SEA_POWER_GAME_DIR/Sea Power_Data/Managed"
  ```

The separate experiment and read-only observer projects are historical probes. See the [upstream MVP archive](https://github.com/heyustudio/sea-power-ai-mod/tree/3452fb691cdb57359a16580b4816f9127557f96e/archive/mvp-python) for their original protocols and evidence.
