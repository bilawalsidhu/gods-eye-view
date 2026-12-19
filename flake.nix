{
  description = "God's Eye View development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      devShells = forAllSystems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
          linux = pkgs.stdenv.hostPlatform.isLinux;
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_24
              pkgs.git
            ]
            # Nixpkgs has no Chromium on Darwin; let Puppeteer download its own there.
            ++ pkgs.lib.optional linux pkgs.chromium;

            env = pkgs.lib.optionalAttrs linux {
              PUPPETEER_SKIP_DOWNLOAD = "1";
              PUPPETEER_EXECUTABLE_PATH = "${pkgs.chromium}/bin/chromium";
            };
          };
        }
      );
    };
}
