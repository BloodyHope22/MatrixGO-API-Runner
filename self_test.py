"""Offline unit checks using synthetic records only; no API calls or reference files."""
import uuid

import server as s


def main():
    record = {
        'id': '900001',
        'original': 'call zero one two three four five six seven eight',
        'translation': 'اتصل صفر واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية',
        'normalized': 'اتصل بالرقم ٠١٢٣٤٥٦٧٨',
    }
    token = 'MatrixGO-' + str(uuid.uuid4())
    answer = {
        'token': token,
        'id': record['id'],
        'valid': True,
        'modify': False,
        'norm': False,
        'review': False,
        'translation': '',
        'normalized': '',
        'reason': '',
    }

    assert s.validate(answer, record, token) == answer
    assert s.digit_audit(record, answer) == []
    assert s.cost(
        {'input_tokens': 100, 'output_tokens': 10},
        '30m',
    ) == s.Decimal('0.000015')

    changed = {
        **answer,
        'translation': 'اتصل الآن صفر واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية',
        'modify': True,
        'norm': True,
        'normalized': record['normalized'],
    }
    final, comparison = s.consensus(record, answer, changed)
    assert not comparison['agreement']
    assert final['review']

    for invalid in (
        {**answer, 'id': '900002'},
        {**answer, 'review': 'false'},
    ):
        try:
            s.validate(invalid, record, token)
        except ValueError:
            continue
        raise AssertionError('Invalid synthetic answer was accepted')

    print('PASS: synthetic response validation, conservative digit check, cost calculation, and disagreement review.')


if __name__ == '__main__':
    main()
