import unittest
import xml.etree.ElementTree as ET

from cg_signal.feeds import parse_date, parse_feed_document, summary_text


class FeedParsingTests(unittest.TestCase):
    def test_preserve_complete_rss_list_items_but_not_incidental_line_breaks(self):
        html = ('<ul class="news">\n<li>新刊の発売</li>\n<li>光の減衰や影を\n数式に頼らず解説</li>'
                '<li class="last">A &amp; B</li>\n</ul>')
        self.assertEqual(summary_text(html), "新刊の発売\n光の減衰や影を 数式に頼らず解説\nA & B")
        self.assertEqual(summary_text("<OL><LI>one</LI><LI>two</LI></OL>"), "one\ntwo")
        self.assertEqual(summary_text("Commercial use is allowed\nonly with a license."),
                         "Commercial use is allowed only with a license.")
        for claim, limit in (("Assets can be used commercially", "only with a paid subscription."),
                             ("The plug-in supports commercial use", "if you buy a Pro license."),
                             ("The plug-in supports commercial use", "for paid subscribers only."),
                             ("Commercial use is allowed", "(when a paid plan is active)."),
                             ("The plug-in supports free redistribution", "for Pro subscribers."),
                             ("The tool supports 4K export", "A paid subscription is required."),
                             ("動画素材の書き出しが可能", "別途有償プランへの加入が必要"),
                             ("生成した素材は商用利用が可能", "有料版に限る"),
                             ("素材は自由に配布できる", "（有料会員のみ）"),
                             ("商用利用が可能", "ただし有料版に限る")):
            self.assertEqual(summary_text(f"<ul><li>{claim}</li><li>{limit}</li></ul>"), claim + " " + limit)
        for raw in ("Intro <ul><li>first</li><li>second</li></ul> end",
                    "<ul><li>first<ul><li>inner</li></ul></li><li>second</li></ul>",
                    "<ul><li>first</li><li>second</li></ul><p>Restrictions apply.</p>"):
            self.assertNotIn("\n", summary_text(raw))

    def test_ascii_whitespace_before_xml_declaration_is_ignored(self):
        root = parse_feed_document(b" \t\r\n<?xml version='1.0'?><rss><channel /></rss>")
        self.assertEqual(root.tag, "rss")

    def test_valid_feed_is_parsed(self):
        root = parse_feed_document(b"<?xml version='1.0'?><rss><channel /></rss>")
        self.assertEqual(root.tag, "rss")

    def test_script_appended_after_atom_feed_is_ignored(self):
        payload = (
            b"<?xml version='1.0'?><feed xmlns='http://www.w3.org/2005/Atom'>"
            b"<entry><title>Unreal update</title></entry></feed>"
            b"<script>cloudflare()</script>"
        )
        root = parse_feed_document(payload)
        entries = [node for node in root.iter() if node.tag.endswith("entry")]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0].find("{http://www.w3.org/2005/Atom}title").text, "Unreal update")

    def test_genuinely_broken_xml_still_raises(self):
        with self.assertRaises(ET.ParseError):
            parse_feed_document(b"<rss><channel>")

    def test_missing_or_invalid_date_does_not_use_current_time(self):
        self.assertIsNone(parse_date(""))
        self.assertIsNone(parse_date("not a date"))


if __name__ == "__main__":
    unittest.main()
