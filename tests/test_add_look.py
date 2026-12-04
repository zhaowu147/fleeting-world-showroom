"""Import tests use temporary files; they never touch the real catalog or photos."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

spec = importlib.util.spec_from_file_location('add_look', Path(__file__).parents[1] / 'tools' / 'add-look.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ImportTests(unittest.TestCase):
    def test_invalid_colors_and_tint_count(self):
        for value in ('', '#123', '#FFFFFF,', 'red', '#123456,#abcdef,#badhex'):
            with self.assertRaises(ValueError):
                module.parse_colors(value)
        with self.assertRaises(ValueError):
            module.parse_colors('#123456,#abcdef', count=3)
        self.assertEqual(module.parse_colors('112233, #abcdef'), ['#112233', '#abcdef'])

    def test_empty_foreground_and_alpha_preservation(self):
        with self.assertRaises(ValueError):
            module.alpha_bbox(Image.new('RGBA', (10, 10)))
        image = Image.new('RGBA', (10, 10), (120, 80, 40, 128))
        aligned = module.align_to_template(image, image)
        self.assertEqual(aligned.getpixel((5, 5)), (120, 80, 40, 128))

    def test_failed_commit_restores_images_and_catalog(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            staging = root / 'staging'
            staging.mkdir()
            image = root / 'front.webp'
            catalog = root / 'catalog.json'
            image.write_bytes(b'old-image')
            catalog.write_bytes(b'old-catalog')
            new_image = staging / 'new-image'
            new_catalog = staging / 'new-catalog'
            new_image.write_bytes(b'new-image')
            new_catalog.write_bytes(b'new-catalog')
            original_replace = os.replace

            def fail_catalog(source, destination):
                if source == new_catalog:
                    raise OSError('simulated disk write failure')
                original_replace(source, destination)

            with patch.object(module.os, 'replace', side_effect=fail_catalog):
                with self.assertRaises(OSError):
                    module.commit_files([(new_image, image), (new_catalog, catalog)], staging)
            self.assertEqual(image.read_bytes(), b'old-image')
            self.assertEqual(catalog.read_bytes(), b'old-catalog')

    def test_existing_real_board_is_preserved(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            showroom = root / 'assets' / 'showroom'
            showroom.mkdir(parents=True)
            template = showroom / 'sp-model.webp'
            photo = Image.new('RGBA', (40, 80))
            photo.paste((150, 100, 80, 255), (10, 5, 30, 75))
            photo.save(template)
            board = showroom / 'existing-board.webp'
            photo.save(board)
            original_board = board.read_bytes()
            catalog = root / 'showroom-catalog.json'
            catalog.write_text(json.dumps({'version': 2, 'collections': [{
                'id': 'test-look', 'series': 'test-series',
                'steps': [{'id': 'board', 'url': './assets/showroom/existing-board.webp'}],
            }], 'series': [{'id': 'test-series', 'zh': '测试系列'}]}))
            args = argparse.Namespace(
                id='test-look', en='Test', zh='测试', front=template, back=template,
                piece=None, macro=None, craft=None, board=None, keep_board=False, rebuild_board=False, series=None,
            )
            with patch.multiple(module, ROOT=root, SHOWROOM_DIR=showroom, CATALOG_PATH=catalog, TEMPLATE_PATH=template):
                module.import_look(args, ['#123456'], ['#123456'] * 3)
            self.assertEqual(board.read_bytes(), original_board)
            entry = json.loads(catalog.read_text())['collections'][0]
            self.assertEqual(entry['series'], 'test-series')
            self.assertEqual(entry['steps'][2]['url'], './assets/showroom/existing-board.webp')
            self.assertTrue((showroom / 'test-look-front.webp').exists())
            self.assertEqual(list(showroom.glob('.look-*')), [])

    def test_bad_id_is_rejected_before_writing(self):
        args = ['add-look.py', '--id', '../escape', '--en', 'Test', '--zh', '测试',
                '--front', '/missing.png', '--back', '/missing.png', '--swatches', '#123456']
        with patch('sys.argv', args), patch.object(module, 'import_look') as import_look:
            with self.assertRaises(SystemExit) as result:
                module.main()
            self.assertEqual(result.exception.code, 2)
            import_look.assert_not_called()


if __name__ == '__main__':
    unittest.main()
