"""Project interview documents into the company names selected for display."""

import hmac
import html
import json
import re
import secrets
from difflib import SequenceMatcher
from urllib.parse import quote, quote_plus


PRIVACY_FILE = ".interview-company-privacy.json"
_H1 = re.compile(r"^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$", re.MULTILINE)
_SETEXT_H1 = re.compile(r"^ {0,3}(\S[^\n]*)\n {0,3}=+[ \t]*$", re.MULTILINE)
_H2 = re.compile(r"^ {0,3}##(?:[ \t]+|$)", re.MULTILINE)
_FIELD = re.compile(r"^\s*(?:[-+*]\s+)?(公司|岗位|状态|状态颜色|归档)\s*[:：]\s*(.*?)\s*$")


def read_privacy(root):
    try:
        with (root / PRIVACY_FILE).open(encoding="utf-8") as file:
            preferences = json.load(file)
    except FileNotFoundError:
        return {"version": "", "key": "", "aliases": {}, "hidden": []}

    if not isinstance(preferences, dict):
        raise ValueError("Invalid interview company privacy settings")
    version, key, aliases, hidden = (preferences.get(field) for field in ("version", "key", "aliases", "hidden"))
    if (not isinstance(version, str) or not version or not isinstance(key, str) or not key or
            not isinstance(aliases, dict) or not isinstance(hidden, list) or
            not all(isinstance(name, str) and name in aliases for name in hidden) or
            not all(isinstance(alias, str) and re.fullmatch(r"匿名公司〔\d{2,}〕", alias) for alias in aliases.values()) or
            len(set(aliases.values())) != len(aliases)):
        raise ValueError("Invalid interview company privacy settings")
    return preferences


def _company(entry):
    markdown = entry["markdown"]
    section = _H2.search(markdown)
    opening = markdown[:section.start()] if section else markdown
    headings = (match for heading in (_H1, _SETEXT_H1) if (match := heading.search(opening)))
    title = min(headings, key=lambda match: match.start(), default=None)
    metadata = opening[title.end():] if title else opening
    company = ""
    for line in metadata.splitlines():
        if not line.strip():
            continue
        field = _FIELD.fullmatch(line)
        if not field:
            break
        if field[1] == "公司":
            company = field[2]
    if company:
        return company, company
    heading = title[1] if title else entry["name"]
    raw = re.split(r"\s*[·｜|]\s*", heading, maxsplit=1)[0]
    plain = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", raw)
    plain = re.sub(r"(\*{1,3}|`+)(.+?)\1|(?<!\w)(_{1,3})(.+?)\3(?!\w)", r"\2\4", plain)
    name = html.unescape(re.sub(r"\\([^\w\s])", r"\1", plain)).strip()
    return name or entry["name"], raw


def documents(catalog):
    return [
        *catalog["records"], *catalog["projects"], *catalog["knowledge"],
        *([catalog["template"]] if catalog["template"] else []),
    ]


def _forms(text):
    return (
        text, quote(text, safe=""), quote(text, safe="/"), quote_plus(text, safe=""),
        html.escape(text),
        "".join(f"&#{ord(char)};" for char in text),
        "".join(f"&#x{ord(char):x};" for char in text),
    )


def _matcher(terms):
    if not terms:
        return None, {}
    ordered = sorted(terms, key=len, reverse=True)
    pattern = re.compile("|".join(re.escape(term) for term in ordered), re.IGNORECASE)
    return pattern, {term.casefold(): replacement for term, replacement in terms.items()}


class InterviewPrivacy:
    def __init__(self, catalog, preferences):
        self.catalog = catalog
        self.preferences = preferences
        self.hidden = set(preferences["hidden"])
        self.aliases = preferences["aliases"]
        companies_by_path = {entry["path"]: _company(entry) for entry in catalog["records"]}
        self.record_companies = {path: name for path, (name, _) in companies_by_path.items()}
        self.companies = {}
        for name in self.record_companies.values():
            self.companies.setdefault(name.casefold(), name)

        self.forward = {}
        self.reverse = {}
        self.paths = {}
        for key in sorted(self.hidden):
            self._substitution(self.companies.get(key, key), self.aliases[key])
        for name, heading in companies_by_path.values():
            if heading and heading != name and name.casefold() in self.hidden:
                self._substitution(heading, self.aliases[name.casefold()])
        self.mask_pattern, self.mask_values = _matcher(self.forward)
        occupied = {entry["path"].casefold() for entry in documents(catalog)}
        for entry in documents(catalog):
            path = entry["path"]
            name = entry["name"]
            masked_name = self.mask(name)
            company = self.record_companies.get(path, "").casefold()
            if company in self.hidden and not masked_name.startswith(self.aliases[company]):
                masked_name = self.aliases[company]
            if masked_name == name:
                continue
            folder, _, filename = path.rpartition("/")
            suffix = filename[len(name):]
            candidate = f"{folder}/{masked_name}{suffix}"
            counter = 2
            while candidate.casefold() in occupied:
                candidate = f"{folder}/{masked_name} ({counter}){suffix}"
                counter += 1
            occupied.add(candidate.casefold())
            self.paths[path] = candidate
            self._substitution(path, candidate)
        self.mask_pattern, self.mask_values = _matcher(self.forward)
        self.restore_pattern, self.restore_values = _matcher(self.reverse)

    def _substitution(self, original, alias):
        for raw, public in zip(_forms(original), _forms(alias)):
            self.forward.setdefault(raw, public)
            self.reverse.setdefault(public, raw)

    def mask(self, text):
        if not self.mask_pattern:
            return text
        return self.mask_pattern.sub(lambda match: self.mask_values.get(match[0].casefold(), match[0]), text)

    def restore(self, text, original=None):
        if not self.restore_pattern:
            return text

        def restore_aliases(line, previous=""):
            if previous and self.mask_pattern:
                variants = [
                    (self.mask_values.get(match[0].casefold(), match[0]), match[0])
                    for match in self.mask_pattern.finditer(previous)
                ]
                if [public for public, _ in variants] == self.restore_pattern.findall(line):
                    originals = iter(raw for _, raw in variants)
                    return self.restore_pattern.sub(lambda _: next(originals), line)
            return self.restore_pattern.sub(lambda match: self.restore_values.get(match[0].casefold(), match[0]), line)

        if original is None:
            return restore_aliases(text)
        before = original.splitlines(keepends=True)
        after = text.splitlines(keepends=True)
        matcher = SequenceMatcher(None, [self.mask(line) for line in before], after)
        for change, start, end, new_start, new_end in matcher.get_opcodes():
            if change == "equal":
                after[new_start:new_end] = before[start:end]
            elif new_end - new_start == end - start:
                after[new_start:new_end] = [restore_aliases(line, previous)
                                            for line, previous in zip(after[new_start:new_end], before[start:end])]
            else:
                after[new_start:new_end] = [restore_aliases(line) for line in after[new_start:new_end]]
        return "".join(after)

    def public_path(self, path):
        return self.paths.get(path, path)

    def public_revision(self, revision):
        if not self.hidden:
            return revision
        return hmac.digest(self.preferences["key"].encode(), revision.encode(), "sha256").hex()

    def public_entry(self, entry):
        path = self.public_path(entry["path"])
        public = {"path": path, "name": path.rsplit("/", 1)[-1].rsplit(".", 1)[0], "markdown": self.mask(entry["markdown"])}
        if "revision" in entry:
            public["revision"] = self.public_revision(entry["revision"])
        return public

    def public_settings(self):
        return {
            "version": self.preferences["version"],
            "companies": [
                {"name": self.aliases[key] if key in self.hidden else self.mask(name), "hidden": key in self.hidden}
                for key, name in self.companies.items()
            ],
        }

    def payload(self):
        return {
            **{key: [self.public_entry(entry) for entry in self.catalog[key]] for key in ("records", "projects", "knowledge")},
            "template": self.public_entry(self.catalog["template"]) if self.catalog["template"] else None,
            "companyPrivacy": self.public_settings(),
        }

    def change(self, name, hide):
        hidden = set(self.hidden)
        if hide:
            key = next((key for key, original in self.companies.items() if self.mask(original) == name and key not in hidden), None)
            if key is None:
                raise KeyError(name)
            hidden.add(key)
        else:
            key = next((key for key in self.companies if key in hidden and self.aliases[key] == name), None)
            if key is None:
                raise KeyError(name)
            hidden.remove(key)
        projection = self._with_hidden(hidden)
        return projection, projection.mask(self.companies[key])

    def set_all_hidden(self, hide):
        return self._with_hidden(self.hidden.union(self.companies) if hide else set())

    def _with_hidden(self, hidden):
        if hidden == self.hidden and self.preferences["version"]:
            return self
        aliases = dict(self.aliases)
        missing = hidden.difference(aliases)
        if missing:
            existing = "\n".join(entry["path"] + "\n" + entry["markdown"] for entry in documents(self.catalog))
            used = set(aliases.values())
            index = len(aliases)
            for key in self.companies:
                if key not in missing:
                    continue
                while True:
                    index += 1
                    alias = f"匿名公司〔{index:02d}〕"
                    if alias not in existing and alias not in used:
                        break
                aliases[key] = alias
        preferences = {
            "version": secrets.token_urlsafe(16),
            "key": self.preferences["key"] or secrets.token_hex(32),
            "aliases": aliases,
            "hidden": sorted(hidden),
        }
        return InterviewPrivacy(self.catalog, preferences)
