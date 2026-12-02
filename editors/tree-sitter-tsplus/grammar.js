/**
 * @file Tree-sitter grammar for TS Plus: TypeScript with optional syntax features.
 * @license MIT
 *
 * Extends tree-sitter-typescript with the TS Plus constructs described in
 * docs/decisions.md. Tree-sitter requires grammars to be JavaScript files.
 */

/// <reference types="tree-sitter-cli/dsl" />

const TypeScript = require("tree-sitter-typescript/typescript/grammar");

/** Contextual keywords: they remain usable as identifiers. */
const KEYWORDS = ["effect", "gen", "error", "service", "layer", "defer"];

module.exports = grammar(TypeScript, {
  name: "tsplus",

  conflicts: ($, previous) =>
    previous.concat([
      [$.primary_expression, $.generator_marker],
      [$.primary_expression, $.method_definition],
      [$.primary_expression, $.arrow_function],
      [$.primary_expression, $._property_name, $.generator_marker],
      [$.primary_expression, $.error_declaration],
      [$.primary_expression, $.service_declaration],
      [$.primary_expression, $.layer_declaration],
      [$.primary_expression, $._property_name, $.error_declaration],
      [$.primary_expression, $._property_name, $.service_declaration],
      [$.primary_expression, $._property_name, $.layer_declaration],
      [$.call_expression, $.binary_expression, $.instantiation_expression, $.try_expression],
      [$._property_name, $.generator_marker],
      [$.arrow_function, $._property_name],
      [$.primary_expression, $.defer_statement],
      [$.primary_expression, $._property_name, $.defer_statement],
    ]),

  rules: {
    _reserved_identifier: (_, previous) => choice(...KEYWORDS, previous),

    /** `effect`, `effect(args)` or `gen(M)` in front of a function, a method or a block. */
    generator_marker: ($) =>
      choice(
        seq("effect", optional(field("arguments", $.arguments))),
        seq("gen", field("arguments", $.arguments)),
      ),

    function_declaration: ($, previous) =>
      prec.right("declaration", seq(optional(field("marker", $.generator_marker)), previous)),

    function_expression: ($, previous) =>
      prec("literal", seq(optional(field("marker", $.generator_marker)), previous)),

    arrow_function: ($, previous) => seq(optional(field("marker", $.generator_marker)), previous),

    // Effect generators are a language error, which the translator reports.
    generator_function_declaration: ($, previous) =>
      prec.right("declaration", seq(optional(field("marker", $.generator_marker)), previous)),

    generator_function: ($, previous) =>
      prec("literal", seq(optional(field("marker", $.generator_marker)), previous)),

    method_definition: ($) =>
      prec.left(
        seq(
          optional($.accessibility_modifier),
          optional("static"),
          optional($.override_modifier),
          optional("readonly"),
          optional("async"),
          optional(choice("get", "set", "*")),
          optional(field("marker", $.generator_marker)),
          field("name", $._property_name),
          optional("?"),
          $._call_signature,
          field("body", $.statement_block),
        ),
      ),

    /** `effect { ... }` and `gen(M) { ... }`. */
    generator_block: ($) =>
      prec("literal", seq(field("marker", $.generator_marker), field("body", $.statement_block))),

    primary_expression: ($, previous) => choice(previous, $.generator_block),

    /** `try x`: an effect from code that throws. */
    try_expression: ($) => prec.right("unary_void", seq("try", field("argument", $.expression))),

    /** `x! catch (e: T) { ... }`. */
    catch_expression: ($) =>
      prec.left("ternary", seq(field("value", $.expression), field("handler", $.catch_clause))),

    expression: ($, previous) => choice(previous, $.try_expression, $.catch_expression),

    /** `error Name { fields }`, optionally with arguments: `error("tag") Name { ... }`. */
    error_declaration: ($) =>
      seq(
        "error",
        optional(field("arguments", $.arguments)),
        field("name", $._type_identifier),
        field("body", $.object_type),
      ),

    /** `service Name { members }`, optionally with arguments: `service("key") Name { ... }`. */
    service_declaration: ($) =>
      seq(
        "service",
        optional(field("arguments", $.arguments)),
        field("name", $._type_identifier),
        field("body", $.object_type),
      ),

    /** `layer(Service) Name { ... }` or `layer(Service) Name(params) { ... }`. */
    layer_declaration: ($) =>
      seq(
        "layer",
        field("arguments", $.arguments),
        field("name", $.identifier),
        optional(field("parameters", $.formal_parameters)),
        field("body", $.statement_block),
      ),

    /** `defer x;` or `defer { ... }`: runs on exit from the enclosing block. */
    defer_statement: ($) =>
      seq("defer", field("body", choice($.statement_block, $.expression_statement))),

    statement: ($, previous) => choice(previous, $.defer_statement),

    declaration: ($, previous) =>
      choice(previous, $.error_declaration, $.service_declaration, $.layer_declaration),
  },
});
