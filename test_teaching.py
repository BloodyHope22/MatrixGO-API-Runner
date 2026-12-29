"""Offline retrieval checks with temporary synthetic examples only."""
import json
import tempfile
from pathlib import Path

from teaching import Teaching


def main():
    sample = {
        'example_id': 'SYNTH-1',
        'kind': 'synthetic illustration',
        'tags': ['question'],
        'record': {
            'id': '900001',
            'platformId': '800001',
            'original': 'Can Alex send a message?',
            'translation': 'هل يمكن لأليكس إرسال رسالة؟',
            'normalized': 'هل يمكن لأليكس إرسال رسالة؟',
        },
        'decision': {
            'valid': True,
            'modify': False,
            'norm': False,
            'review': False,
            'translation': '',
            'normalized': '',
            'reason': '',
        },
        'lesson': 'Preserve the question form.',
    }

    with tempfile.TemporaryDirectory() as temp_dir:
        path = Path(temp_dir) / 'teaching_examples.json'
        optional = Teaching(Path(temp_dir) / 'absent.json')
        assert optional.examples == []
        assert optional.select({'id': '1', 'original': 'A synthetic record'})[0] == []

        path.write_text(json.dumps([sample], ensure_ascii=False), encoding='utf-8')
        bank = Teaching(path)
        selected, _ = bank.select({'id': '900002', 'original': 'Can Jordan send a message?'})
        assert len(selected) == 1
        assert 'id' not in selected[0]['record']
        assert 'platformId' not in selected[0]['record']

        exact, audit = bank.select(sample['record'])
        assert exact == []
        assert audit['excluded_exact_examples'] == ['SYNTH-1']
        bank.verify()

    print('PASS: optional examples, synthetic retrieval, identifier stripping, and exact-source exclusion.')


if __name__ == '__main__':
    main()
