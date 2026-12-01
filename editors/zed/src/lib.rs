//! Zed support for ETS-Lang: `.ets` files are checked by the TypeScript 7.1
//! language server of the project, which runs the ETS-Lang content mapper.

use zed_extension_api::{self as zed, LanguageServerId, Result, Worktree, settings::LspSettings};

/// Language server name in `extension.toml` and in the `lsp` settings.
const SERVER: &str = "ets";

/// The `tsc` launcher of the project's TypeScript, relative to the worktree root.
const TSC: &str = "node_modules/typescript/bin/tsc";

struct EtsExtension;

impl zed::Extension for EtsExtension {
    fn new() -> Self {
        Self
    }

    fn language_server_command(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<zed::Command> {
        let lsp_arguments = || vec!["--lsp".to_string(), "--stdio".to_string()];

        // `lsp.ets.binary` in Zed settings overrides the server command.
        let binary = LspSettings::for_worktree(SERVER, worktree)
            .ok()
            .and_then(|settings| settings.binary);
        if let Some(path) = binary.as_ref().and_then(|binary| binary.path.clone()) {
            let args = binary.and_then(|binary| binary.arguments).unwrap_or_else(lsp_arguments);
            return Ok(zed::Command { command: path, args, env: Vec::new() });
        }

        worktree
            .read_text_file("node_modules/typescript/package.json")
            .map_err(|_| "ETS needs TypeScript 7.1 or later in the project's node_modules".to_string())?;
        let mut args = vec![format!("{}/{TSC}", worktree.root_path())];
        args.extend(lsp_arguments());
        Ok(zed::Command { command: zed::node_binary_path()?, args, env: Vec::new() })
    }

    fn language_server_initialization_options(
        &mut self,
        _language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<serde_json::Value>> {
        // Content mappers run only with `runExternalCode`, because they execute
        // code from the project. `lsp.ets.initialization_options` can turn it off.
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

zed::register_extension!(EtsExtension);
