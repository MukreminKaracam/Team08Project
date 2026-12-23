import unittest
from tools.evaluate_story_pair import diagnostics, tokenize

class AutomaticMetricTests(unittest.TestCase):
    def test_turkish_case_and_apostrophe(self):
        self.assertEqual(tokenize("İYİ IŞIK Deniz'in 17!"),['iyi','ışık',"deniz'in"])

    def test_repeated_trigram_diagnostic(self):
        metrics=diagnostics('bir iki üç bir iki üç')
        self.assertAlmostEqual(metrics['repeated_trigram_ratio'],.25)
        self.assertIsNone(metrics['mattr_50'])

    def test_fixed_window_distinguishes_repetition(self):
        repeated=diagnostics(' '.join(['aynı']*60))
        self.assertAlmostEqual(repeated['mattr_50'],1/50)
        self.assertAlmostEqual(repeated['repeated_trigram_ratio'],1-1/58)

    def test_empty_text_has_no_defined_ratios(self):
        metrics=diagnostics('')
        self.assertEqual(metrics['lexical_tokens'],0)
        self.assertIsNone(metrics['distinct_2'])
        self.assertIsNone(metrics['repeated_trigram_ratio'])

if __name__=='__main__':unittest.main()
