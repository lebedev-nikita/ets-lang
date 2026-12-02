//! Zed support for TS Plus: `.tsp` files are checked by the TypeScript 7.1
//! language server of the project, which runs the TS Plus content mapper.
//! The server is started through `tsplus-lsp` of the tsplus package, which also
//! registers the content mapper for `.tsp` files outside any tsconfig: Zed
//! extensions cannot send the request that does it.

use zed_extension_api::{self as zed, LanguageServerId, Result, Worktree, settings::LspSettings};

/// Language server name in `extension.toml` and in the `lsp` settings.
const SERVER: &str = "tsplus";

/// `tsplus-lsp` of the tsplus package, relative to the package.
const TSPLUS_LSP: &str = "src/+lsp.ts";

struct TsPlusExtension;

impl zed::Extension for TsPlusExtension {
    fn new() -> Self {
        Self
    }

    fn language_server_command(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<zed::Command> {
        let lsp_arguments = || vec!["--lsp".to_string(), "--stdio".to_string()];

        // `lsp.tsp.binary` in Zed settings overrides the server command.
        let binary = LspSettings::for_worktree(SERVER, worktree)
            .ok()
            .and_then(|settings| settings.binary);
        if let Some(path) = binary.as_ref().and_then(|binary| binary.path.clone()) {
            let args = binary.and_then(|binary| binary.arguments).unwrap_or_else(lsp_arguments);
            return Ok(zed::Command { command: path, args, env: Vec::new() });
        }

        // The package is the worktree itself in the tsplus repository. The
        // script is not checked first: `read_text_file` does not see ignored
        // directories such as node_modules.
        let is_package = worktree
            .read_text_file("package.json")
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .is_some_and(|manifest| manifest["name"] == "tsplus");
        let package = if is_package { String::new() } else { "node_modules/tsplus/".to_string() };
        // Node.js of the system strips the types of `tsplus-lsp`; the one that Zed
        // installs can be too old for it.
        let node = match worktree.which("node") {
            Some(node) => node,
            None => zed::node_binary_path()?,
        };
        Ok(zed::Command {
            command: node,
            args: vec![format!("{}/{package}{TSPLUS_LSP}", worktree.root_path())],
            env: Vec::new(),
        })
    }

    fn language_server_initialization_options(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<serde_json::Value>> {
        // Content mappers run only with `runExternalCode`, because they execute
        // code from the project. `lsp.tsp.initialization_options` can turn it off.
        let mut options = serde_json::json!({ "runExternalCode": true });
        let user = LspSettings::for_worktree(SERVER, worktree)
            .ok()
            .and_then(|settings| settings.initialization_options);
        if let (Some(serde_json::Value::Object(user)), Some(options)) = (user, options.as_object_mut()) {
            options.extend(user);
        }
        Ok(Some(options))
    }
}

zed::register_extension!(TsPlusExtension);
