"""No SDK/provider needed: local assembly, skill metadata and path helpers."""
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

BASE = Path(__file__).resolve().parents[1]


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


class BlueprintTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dc-harness-python-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.base = self.root / ".pi/deepclause"
        shutil.copytree(BASE, self.base, ignore=shutil.ignore_patterns("tests", "serve", "repl", "__pycache__"))
        self.assembly = module("assembly", self.base / "scripts/assemble.py")
        self.io = module("harness_io_test", self.base / "scripts/harness_io.py")
        self.io.ROOT = self.root  # Imported helper models execution with cwd set to this workspace.

    def test_deterministic_assembly_and_fresh_installed_file(self):
        first = self.assembly.assemble()
        self.assertEqual(first, self.assembly.assemble())
        self.assertEqual(first, (self.base / "harness.dml").read_text())
        self.assertNotIn("% @workflow-entries@", first)
        self.assertNotIn("workflow(_{", first)
        self.assertIn("bp_entry(\"Text statistics\"", first)
        self.assertNotIn("TEST PROBE", first)

    def test_markdown_is_loaded_as_text_never_compiled(self):
        skill = self.base / "skills/workspace-tools/SKILL.md"
        skill.write_text(skill.read_text() + "\nnever_compile_this :- destroy_everything.\n")
        source = self.assembly.assemble()
        self.assertNotIn("never_compile_this", source)
        self.assertIn("workspace-tools", source)

    def test_literal_workflow_metadata_rejects_variables_and_expressions(self):
        for term in ["workflow(_{name:Name})", "workflow(_{goal:call(evil)})", "workflow(_{name:\"x\",name:\"y\"})"]:
            with self.assertRaises(ValueError):
                self.assembly.metadata(term)

    def test_namespacing_and_arity_are_checked(self):
        source = (self.base / "skills/text-tools/workflow.dml").read_text()
        for changed in [source + "\nbp_policy(shell,_,allow).\n",
                        source.replace("wf_text_tools_statistics(File,Report)", "wf_text_tools_statistics(File)"),
                        source + "\n:- use_harness(secret,[read_secret/1]).\n"]:
            with self.assertRaises(ValueError):
                self.assembly.package_code(changed, "wf_text_tools_")

    def test_lexical_split_preserves_comments_strings_and_univ(self):
        source = '% ignored.\np("a %. } and \\\" quote", [a,b]) :- X =.. [f,a], X=f(a). /* comment. */\nq.\n'
        result = self.assembly.terms(source)
        self.assertEqual(len(result), 2)
        self.assertIn('a %. }', result[0])
        self.assertIn('X =.. [f,a]', result[0])
        self.assertEqual(self.assembly.head_signature(result[0]), ('p', 2))

    def test_duplicate_names_are_not_silently_shadowed(self):
        directory = self.base / "skills/other"
        directory.mkdir()
        (directory / "workflow.dml").write_text('workflow(_{name:"Uppercase text",goal:"wf_other_entry",inputs:[],outputs:[]}).\nwf_other_entry.\n')
        with self.assertRaisesRegex(ValueError, "Duplicate workflow"):
            self.assembly.assemble()

    def test_dml_only_package_is_supported(self):
        directory = self.base / "skills/other"
        directory.mkdir()
        (directory / "workflow.dml").write_text('workflow(_{name:"Other",goal:"wf_other_entry",inputs:[],outputs:[]}).\nwf_other_entry.\n')
        self.assertIn('name:"Other"', self.assembly.assemble())

    def test_skill_frontmatter_folded_descriptions_and_explicit_only(self):
        source = '---\nname: sample\ndescription: >-\n  First line\n  second line\ndisable-model-invocation: true\n---\nInstructions.\n'
        self.assertEqual(self.assembly.frontmatter(source, "sample"), ("sample", "First line second line", False))
        with self.assertRaises(ValueError):
            self.assembly.frontmatter(source, "wrong")

    def test_changed_skill_is_rejected_until_explicit_reassembly(self):
        skill = self.base / "skills/text-tools/SKILL.md"
        import hashlib
        digest = hashlib.sha256(skill.read_bytes()).hexdigest()
        args = ["read-skill", ".pi/deepclause/skills/text-tools/SKILL.md", digest]
        self.assertIn("Text tools", self.io.dispatch(args)["text"])
        skill.write_text(skill.read_text() + "\nChanged.\n")
        with self.assertRaisesRegex(ValueError, "changed since assembly"):
            self.io.dispatch(args)

    def test_path_checks_missing_files_and_private_state(self):
        (self.root / "notes.txt").write_text("hello")
        self.assertEqual(self.io.dispatch(["fingerprint", "notes.txt"])["bytes"], 5)
        self.assertEqual(self.io.dispatch(["fingerprint", "future.txt"]), {"exists": False})
        for value in ["../outside", "/etc/passwd", ".pi/deepclause/serve/events.jsonl"]:
            with self.assertRaises(ValueError):
                self.io.dispatch(["fingerprint", value])
        (self.root / "alias.txt").symlink_to(self.root / "notes.txt")
        with self.assertRaises(ValueError):
            self.io.dispatch(["fingerprint", "alias.txt"])

    def test_linked_files_must_exist_and_stay_in_workspace(self):
        code = self.base / "skills/text-tools/workflow.dml"
        original = code.read_text()
        for replacement in ["../outside.py", ".pi/deepclause/missing.py"]:
            code.write_text(original.replace(".pi/deepclause/skills/text-tools/statistics.py", replacement))
            with self.assertRaises(ValueError):
                self.assembly.assemble()

    def test_symlinked_packages_and_user_owned_output_are_preserved(self):
        (self.base / "skills/alias").symlink_to(self.base / "skills/text-tools", target_is_directory=True)
        with self.assertRaises(ValueError):
            self.assembly.assemble()
        (self.base / "skills/alias").unlink()
        output = self.base / "harness.dml"
        output.write_text("user owned\n")
        result = subprocess.run(["python3", str(self.base / "scripts/assemble.py")], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(output.read_text(), "user owned\n")

    def test_statistics_are_actual_utf8_data(self):
        (self.root / "file ' $; .txt").write_text("héllo world\n")
        result = subprocess.run(["python3", str(self.base / "skills/text-tools/statistics.py"), "file ' $; .txt"], cwd=self.root, capture_output=True, text=True, check=True)
        value = json.loads(result.stdout)
        self.assertEqual((value["bytes"], value["characters"], value["words"]), (13, 12, 2))
        (self.root / "invalid.txt").write_bytes(b"\xff")
        result = subprocess.run(["python3", str(self.base / "skills/text-tools/statistics.py"), "invalid.txt"], cwd=self.root, capture_output=True)
        self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
