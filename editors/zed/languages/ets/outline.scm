(function_declaration "function" @context name: (identifier) @name) @item
(generator_function_declaration "function" @context name: (identifier) @name) @item
(class_declaration "class" @context name: (_) @name) @item
(abstract_class_declaration "class" @context name: (_) @name) @item
(method_definition name: (_) @name) @item
(interface_declaration "interface" @context name: (_) @name) @item
(type_alias_declaration "type" @context name: (_) @name) @item
(program (lexical_declaration ["const" "let"] @context (variable_declarator name: (identifier) @name) @item))
(program (export_statement (lexical_declaration ["const" "let"] @context (variable_declarator name: (identifier) @name) @item)))
(error_declaration "error" @context name: (_) @name) @item
(service_declaration "service" @context name: (_) @name) @item
(layer_declaration "layer" @context name: (_) @name) @item
