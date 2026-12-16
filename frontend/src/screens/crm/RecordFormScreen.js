import React, { createElement, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput, Modal, Switch, KeyboardAvoidingView, Platform } from 'react-native';
import { ArrowLeft, ChevronDown, Search, X, Check } from 'lucide-react';
import { colors, spacing, radii, typography } from '../../theme';
import { Button } from '../../components/Button';
import { useCrm } from '../../context/CrmContext';
import { crmApi, errorText, newIdempotencyKey } from '../../services/crmApi';
import { Loading, ErrorBox, humanize, money } from './ui';
import { PhotoField } from '../../components/PhotoField';
import { MOBILE_V2 } from '../../navigation/flags';

// One form for every object, built from the object's metadata (fields, types, options,
// lookups, required). The server validates again; its field messages are shown inline.

const EDITABLE = new Set(['text', 'textarea', 'richtext', 'email', 'phone', 'url', 'number', 'currency', 'percent', 'rating', 'date', 'datetime', 'select', 'multiselect', 'boolean', 'lookup', 'files']);
const SYSTEM = new Set(['code', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt']);

function stripHtml(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
}

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The platform's own date / date-time picker (the app runs in a web view). */
export function DateInput({ type, value, onChange }) {
  return createElement('input', {
    type: type === 'datetime' ? 'datetime-local' : 'date',
    value: value || '',
    onChange: (e) => onChange(e.target.value),
    style: {
      width: '100%', boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: radii.input, padding: '11px 12px',
      fontSize: 14, color: colors.textPrimary, backgroundColor: colors.bgCard, fontFamily: 'inherit', outline: 'none'
    }
  });
}

function OptionSheet({ visible, title, options, value, multiple, onChange, onClose }) {
  const selected = multiple ? new Set(value || []) : null;
  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{title}</Text>
            <TouchableOpacity onPress={onClose}>
              <Text style={styles.sheetDone}>Done</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={{ maxHeight: 420 }}>
            {!multiple ? (
              <TouchableOpacity style={styles.option} onPress={() => { onChange(''); onClose(); }}>
                <Text style={[styles.optionText, { color: colors.textMuted }]}>None</Text>
              </TouchableOpacity>
            ) : null}
            {options.map((o) => {
              const on = multiple ? selected.has(o.value) : value === o.value;
              return (
                <TouchableOpacity
                  key={o.value}
                  style={styles.option}
                  onPress={() => {
                    if (multiple) {
                      const next = new Set(selected);
                      if (on) next.delete(o.value); else next.add(o.value);
                      onChange([...next]);
                    } else {
                      onChange(o.value);
                      onClose();
                    }
                  }}
                >
                  <Text style={[styles.optionText, on && { color: colors.primary, fontWeight: '700' }]}>{o.label}</Text>
                  {on ? <Check size={16} color={colors.primary} /> : null}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function LookupSheet({ visible, title, target, onPick, onClose, noNone }) {
  const { activeCode } = useCrm();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  useEffect(() => {
    if (!visible) return undefined;
    const mine = ++seq.current;
    const t = setTimeout(() => {
      crmApi
        .lookup(activeCode, target, q.trim())
        .then((r) => {
          if (mine === seq.current) {
            setRows(r);
            setError('');
          }
        })
        .catch((e) => mine === seq.current && setError(e.message));
    }, 200);
    return () => clearTimeout(t);
  }, [visible, q, target, activeCode]);
  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{title}</Text>
            <TouchableOpacity onPress={onClose}>
              <X size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <View style={styles.lookupSearch}>
            <Search size={16} color={colors.textMuted} />
            <TextInput style={styles.lookupInput} value={q} onChangeText={setQ} placeholder="Search" placeholderTextColor={colors.textMuted} autoFocus autoCapitalize="none" />
          </View>
          <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
            {error ? <Text style={styles.sheetNote}>{error}</Text> : null}
            {!rows && !error ? <Text style={styles.sheetNote}>Searching…</Text> : null}
            {rows && rows.length === 0 ? <Text style={styles.sheetNote}>Nothing found.</Text> : null}
            {noNone ? null : (
              <TouchableOpacity style={styles.option} onPress={() => onPick(null)}>
                <Text style={[styles.optionText, { color: colors.textMuted }]}>None</Text>
              </TouchableOpacity>
            )}
            {(rows || []).map((r) => (
              <TouchableOpacity key={r.id} style={styles.option} onPress={() => onPick(r)}>
                <Text style={styles.optionText} numberOfLines={1}>{r.label}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** Step 3 of a new product: its price in each price book (optional). */
function PriceBookStep({ item, onDone }) {
  const { activeCode, currency, has } = useCrm();
  const [books, setBooks] = useState(null);
  const [prices, setPrices] = useState({});
  const [done, setDone] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const base = item?.values?.unitPrice;
  useEffect(() => {
    if (!has('price_books')) {
      setBooks([]);
      return;
    }
    crmApi.list(activeCode, 'price_books', { limit: 20 }).then((r) => setBooks(r.data || [])).catch(() => setBooks([]));
  }, [activeCode, has]);
  const add = async (b) => {
    const v = Number(String(prices[b.id] ?? base ?? '').replace(/,/g, ''));
    if (!Number.isFinite(v) || v < 0) {
      setError('Enter a price.');
      return;
    }
    setBusy(b.id);
    setError('');
    try {
      await crmApi.savePriceEntry(activeCode, { priceBookId: b.id, itemId: item.id, unitPrice: v, listPrice: v, currency });
      setDone((d) => ({ ...d, [b.id]: v }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.group}>Step 3 of 3 · Price books</Text>
        <Text style={styles.help}>{item?.title || 'The product'} is saved. Add its price to a price book, or finish — you can do this later.</Text>
        {error ? <Text style={styles.alert}>{error}</Text> : null}
        {!books ? <Loading /> : books.length === 0 ? <Text style={styles.help}>No price books yet.</Text> : books.map((b) => (
          <View key={b.id} style={styles.bookRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.bookName} numberOfLines={1}>{b.title}</Text>
              {done[b.id] !== undefined ? <Text style={styles.bookDone}>Added at {money(done[b.id], currency)}</Text> : null}
            </View>
            {done[b.id] === undefined ? (
              <>
                <TextInput style={styles.bookInput} keyboardType="decimal-pad" placeholder={base != null ? String(base) : 'Price'} placeholderTextColor={colors.textMuted}
                  value={prices[b.id] ?? ''} onChangeText={(t) => setPrices((p) => ({ ...p, [b.id]: t }))} />
                <TouchableOpacity style={styles.bookAdd} onPress={() => add(b)} disabled={busy === b.id}>
                  <Text style={styles.bookAddText}>{busy === b.id ? '…' : 'Add'}</Text>
                </TouchableOpacity>
              </>
            ) : <Check size={18} color={colors.success} />}
          </View>
        ))}
      </ScrollView>
      <View style={styles.footer}>
        <Button title="Done" onPress={onDone} />
      </View>
    </>
  );
}

/**
 * Create or edit a record.
 * - `id` set: edit (loads the record, sends only what changed, with its version).
 * - `initialValues` / `initialLookups`: prefill a new record (e.g. a task for this lead).
 */
export function RecordFormScreen({ object, id, initialValues, initialLookups, onBack, onSaved }) {
  const { activeCode } = useCrm();
  const [meta, setMeta] = useState(null);
  const [record, setRecord] = useState(null);
  const [values, setValues] = useState({});
  const [labels, setLabels] = useState({});
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState('');
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [sheet, setSheet] = useState(null); // field key whose picker is open
  const idem = useRef(newIdempotencyKey());
  // Photos picked before the record exists, uploaded right after it is saved: { field: [File] }.
  const [pendingFiles, setPendingFiles] = useState({});
  // New product on the phone (D-193): 1 photos & basics → 2 the rest → 3 price books.
  const wizard = MOBILE_V2 && object === 'catalog_items' && !id;
  const [step, setStep] = useState(1);
  const [savedRow, setSavedRow] = useState(null);

  const load = async () => {
    setLoadError('');
    try {
      const [m, d] = await Promise.all([crmApi.meta(activeCode, object), id ? crmApi.get(activeCode, object, id) : Promise.resolve(null)]);
      setMeta(m);
      if (d) {
        setRecord(d.record);
        const v = {};
        const l = {};
        m.fields.forEach((f) => {
          let x = d.record.values?.[f.key];
          if (f.type === 'richtext') x = stripHtml(x);
          if (f.type === 'datetime') x = toLocalInput(x);
          if (f.type === 'date' && typeof x === 'string') x = x.slice(0, 10);
          v[f.key] = x ?? (f.type === 'multiselect' ? [] : f.type === 'boolean' ? false : '');
          if (f.type === 'lookup' && d.record.lookups?.[f.key]) l[f.key] = d.record.lookups[f.key].label;
        });
        setValues(v);
        setLabels(l);
      } else {
        setValues({ ...(initialValues || {}) });
        setLabels({ ...(initialLookups || {}) });
      }
    } catch (e) {
      setLoadError(e.message || 'Could not open the form.');
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCode, object, id]);

  // Fields in page-layout order, required ones first within the form's first group.
  const groups = useMemo(() => {
    if (!meta) return [];
    const byKey = Object.fromEntries(meta.fields.map((f) => [f.key, f]));
    // Files fields: only photo fields have a phone picker (documents are added on the desktop).
    const usable = (f) => f && !f.readOnly && !SYSTEM.has(f.key) && EDITABLE.has(f.type) && f.key !== 'ownerId' && !(f.type === 'lookup' && (f.lookup === 'users' || f.lookup === 'products' || f.lookup === 'workspaces'))
      && !(f.type === 'files' && !/photo|image|picture/i.test(f.key));
    const seen = new Set();
    const out = [];
    (meta.layout?.sections || []).forEach((s) => {
      if (s.id === 'system' || s.id === 'conversion' || s.id === 'access') return;
      const fields = s.fields.map((k) => byKey[k]).filter((f) => usable(f) && !seen.has(f.key));
      fields.forEach((f) => seen.add(f.key));
      if (fields.length) out.push({ title: s.title, fields });
    });
    const rest = meta.fields.filter((f) => usable(f) && !seen.has(f.key) && f.required);
    if (rest.length) out.unshift({ title: 'Required', fields: rest });
    // A files field not on the page layout (product photos) still belongs on the form.
    const files = meta.fields.filter((f) => f.type === 'files' && usable(f) && !seen.has(f.key) && !rest.includes(f));
    if (files.length) out.unshift({ title: 'Photos', fields: files });
    return out;
  }, [meta]);
  // The product steps: step 1 holds the photos, the name, the category, the price and anything required.
  const BASICS = ['photos', 'name', 'categoryId', 'category', 'unitPrice'];
  const stepGroups = useMemo(() => {
    if (!wizard) return groups;
    const all = groups.flatMap((g) => g.fields);
    const basics = all.filter((f, i) => all.findIndex((x) => x.key === f.key) === i && (BASICS.includes(f.key) || f.required));
    basics.sort((a, b) => (BASICS.indexOf(a.key) + 1 || 99) - (BASICS.indexOf(b.key) + 1 || 99));
    if (step === 1) return [{ title: 'Step 1 of 3 · Photos and basics', fields: basics }];
    const keys = new Set(basics.map((f) => f.key));
    return groups.map((g) => ({ ...g, fields: g.fields.filter((f) => !keys.has(f.key)) })).filter((g) => g.fields.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, wizard, step]);

  const set = (key, v) => {
    setValues((prev) => ({ ...prev, [key]: v }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const outgoing = (f) => {
    const v = values[f.key];
    if (f.type === 'number' || f.type === 'currency' || f.type === 'percent' || f.type === 'rating') {
      if (v === '' || v === null || v === undefined) return null;
      const n = Number(String(v).replace(/,/g, ''));
      return Number.isNaN(n) ? v : n;
    }
    if (f.type === 'datetime') return v ? new Date(v).toISOString() : null;
    if (f.type === 'boolean') return Boolean(v);
    if (f.type === 'multiselect') return v || [];
    if (v === '' || v === undefined) return null;
    return v;
  };

  const save = async () => {
    if (saving) return;
    const fe = {};
    const body = {};
    groups.forEach((g) =>
      g.fields.forEach((f) => {
        if (f.type === 'files') return; // photos upload on their own, after the record exists
        const out = outgoing(f);
        if (f.required && (out === null || out === '' || (Array.isArray(out) && out.length === 0))) fe[f.key] = `Enter ${f.label.toLowerCase()}.`;
        if (id) {
          let before = record?.values?.[f.key] ?? null;
          if (f.type === 'richtext') before = stripHtml(before) || null;
          if (f.type === 'datetime' && before) before = new Date(before).toISOString();
          if (f.type === 'date' && typeof before === 'string') before = before.slice(0, 10);
          if (JSON.stringify(before ?? null) !== JSON.stringify(out ?? null) && !(before == null && (out === false || (Array.isArray(out) && out.length === 0)))) body[f.key] = out;
        } else if (out !== null && !(Array.isArray(out) && out.length === 0) && out !== false) {
          body[f.key] = out;
        }
      })
    );
    setErrors(fe);
    setAlert('');
    if (Object.keys(fe).length) {
      setAlert('Fill in the highlighted fields.');
      return;
    }
    if (id && Object.keys(body).length === 0) {
      onSaved?.(record);
      return;
    }
    setSaving(true);
    try {
      const row = id ? await crmApi.update(activeCode, object, id, body, record.version) : await crmApi.create(activeCode, object, body, idem.current);
      // Photos picked before saving go up now (the first is the cover).
      if (!id && row?.id) {
        for (const [field, files] of Object.entries(pendingFiles)) {
          for (const f of files) {
            try {
              await crmApi.uploadFile(activeCode, object, row.id, f, field);
            } catch (e) {
              setAlert(`Saved, but a photo didn’t upload: ${errorText(e)}`);
            }
          }
        }
      }
      if (wizard) {
        setSavedRow(row);
        setStep(3);
        setSaving(false);
        return;
      }
      onSaved?.(row);
    } catch (e) {
      setErrors(e.fieldErrors || {});
      setAlert(e.status === 409 ? 'Someone else changed this record. Go back and open it again.' : errorText(e));
      setSaving(false);
    }
  };

  /** Step 1 → 2: check only what step 1 asks for. */
  const next = () => {
    const fe = {};
    stepGroups.forEach((g) => g.fields.forEach((f) => {
      if (f.type === 'files') return;
      const out = outgoing(f);
      if (f.required && (out === null || out === '' || (Array.isArray(out) && out.length === 0))) fe[f.key] = `Enter ${f.label.toLowerCase()}.`;
    }));
    setErrors(fe);
    if (Object.keys(fe).length) {
      setAlert('Fill in the highlighted fields.');
      return;
    }
    setAlert('');
    setStep(2);
  };

  const renderField = (f) => {
    const v = values[f.key];
    const err = errors[f.key];
    let control;
    if (f.type === 'files') {
      return (
        <View key={f.key} style={styles.field}>
          <Text style={styles.label}>{f.label}</Text>
          <PhotoField object={object} recordId={id} field={f.key} label={f.label}
            pending={pendingFiles[f.key] || []} onPending={(list) => setPendingFiles((p) => ({ ...p, [f.key]: list }))} />
        </View>
      );
    }
    if (f.key === 'colours' && (f.type === 'text' || f.type === 'textarea')) {
      // Tap the colours the model comes in (D-205); stored as "Red, Black, Blue".
      const picked = String(v || '').split(/[,/|]/).map((x) => x.trim()).filter(Boolean);
      const has = (n) => picked.some((p) => p.toLowerCase() === n.toLowerCase());
      const names = [...COLOUR_LIST.map((c) => c[0]), ...picked.filter((p) => !COLOUR_LIST.some((c) => c[0].toLowerCase() === p.toLowerCase()))];
      control = (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {names.map((n) => {
            const on = has(n);
            const hex = COLOUR_LIST.find((c) => c[0] === n)?.[1] || '#9CA3AF';
            return (
              <TouchableOpacity key={n} onPress={() => { const next = on ? picked.filter((p) => p.toLowerCase() !== n.toLowerCase()) : [...picked, n]; set(f.key, next.length ? next.join(', ') : null); }}
                style={[styles.colourChip, on && { borderColor: colors.primary, backgroundColor: colors.primarySoft || colors.bgMuted }]} accessibilityState={{ selected: on }}>
                <View style={[styles.colourDot, { backgroundColor: hex }]} />
                <Text style={[styles.colourText, on && { color: colors.textPrimary, fontWeight: '700' }]}>{n}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      );
    } else if (f.type === 'select' || f.type === 'multiselect') {
      const multi = f.type === 'multiselect';
      const shown = multi ? (v || []).map((x) => f.options?.find((o) => o.value === x)?.label || x).join(', ') : f.options?.find((o) => o.value === v)?.label || (v ? humanize(v) : '');
      control = (
        <TouchableOpacity style={[styles.input, styles.picker, err && styles.inputError]} onPress={() => setSheet(f.key)}>
          <Text style={[styles.pickerText, !shown && { color: colors.textMuted }]} numberOfLines={1}>{shown || 'Choose…'}</Text>
          <ChevronDown size={16} color={colors.textMuted} />
        </TouchableOpacity>
      );
    } else if (f.type === 'lookup') {
      control = (
        <TouchableOpacity style={[styles.input, styles.picker, err && styles.inputError]} onPress={() => setSheet(f.key)}>
          <Text style={[styles.pickerText, !labels[f.key] && { color: colors.textMuted }]} numberOfLines={1}>{labels[f.key] || 'Search…'}</Text>
          <Search size={16} color={colors.textMuted} />
        </TouchableOpacity>
      );
    } else if (f.type === 'boolean') {
      control = <Switch value={Boolean(v)} onValueChange={(x) => set(f.key, x)} trackColor={{ true: colors.primary, false: colors.borderDark }} />;
    } else if (f.type === 'date' || f.type === 'datetime') {
      control = <DateInput type={f.type} value={v} onChange={(x) => set(f.key, x)} />;
    } else {
      const multiline = f.type === 'textarea' || f.type === 'richtext';
      const keyboardType = f.type === 'email' ? 'email-address' : f.type === 'phone' ? 'phone-pad' : ['number', 'currency', 'percent', 'rating'].includes(f.type) ? 'decimal-pad' : f.type === 'url' ? 'url' : 'default';
      control = (
        <TextInput
          style={[styles.input, multiline && styles.multiline, err && styles.inputError]}
          value={v === null || v === undefined ? '' : String(v)}
          onChangeText={(x) => set(f.key, x)}
          keyboardType={keyboardType}
          multiline={multiline}
          autoCapitalize={f.type === 'email' || f.type === 'url' ? 'none' : 'sentences'}
          placeholderTextColor={colors.textMuted}
        />
      );
    }
    return (
      <View key={f.key} style={styles.field}>
        <Text style={styles.label}>
          {f.label}
          {f.required ? <Text style={{ color: colors.danger }}> *</Text> : null}
        </Text>
        {control}
        {err ? <Text style={styles.error}>{err}</Text> : f.helpText ? <Text style={styles.help}>{f.helpText}</Text> : null}
      </View>
    );
  };

  const sheetField = sheet && meta ? meta.fields.find((f) => f.key === sheet) : null;

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.title} numberOfLines={1}>{meta ? `${id ? 'Edit' : 'New'} ${meta.labelSingular.toLowerCase()}` : ''}</Text>
      </View>
      {wizard && meta ? (
        <View style={styles.steps}>
          {[1, 2, 3].map((n) => <View key={n} style={[styles.stepBar, n <= step && styles.stepOn]} />)}
        </View>
      ) : null}
      {loadError ? (
        <ErrorBox message={loadError} onRetry={load} />
      ) : !meta || (id && !record) ? (
        <Loading />
      ) : wizard && step === 3 ? (
        <PriceBookStep item={savedRow} onDone={() => onSaved?.(savedRow)} />
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {alert ? <Text style={styles.alert}>{alert}</Text> : null}
            {wizard && step === 2 ? <Text style={styles.group}>Step 2 of 3 · Colours, specs and the rest</Text> : null}
            {stepGroups.map((g) => (
              <View key={g.title}>
                <Text style={styles.group}>{g.title}</Text>
                {g.fields.map(renderField)}
              </View>
            ))}
            {wizard && step === 1 ? <Text style={styles.help}>Next: colours & specs, then price books. Everything else can be added later.</Text> : null}
          </ScrollView>
          <View style={styles.footer}>
            {wizard && step === 1 ? (
              <Button title="Next" onPress={next} />
            ) : wizard && step === 2 ? (
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button title="Back" variant="outline" onPress={() => setStep(1)} style={{ flex: 1 }} />
                <Button title={saving ? 'Saving…' : 'Save product'} onPress={save} loading={saving} disabled={saving} style={{ flex: 2 }} />
              </View>
            ) : (
              <Button title={saving ? 'Saving…' : 'Save'} onPress={save} loading={saving} disabled={saving} />
            )}
          </View>
        </>
      )}
      {sheetField && sheetField.type !== 'lookup' ? (
        <OptionSheet
          visible
          title={sheetField.label}
          options={sheetField.options || []}
          value={values[sheetField.key]}
          multiple={sheetField.type === 'multiselect'}
          onChange={(x) => set(sheetField.key, x)}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheetField && sheetField.type === 'lookup' ? (
        <LookupSheet
          visible
          title={sheetField.label}
          target={sheetField.lookup}
          onPick={(r) => {
            set(sheetField.key, r ? r.id : '');
            setLabels((l) => ({ ...l, [sheetField.key]: r ? r.label : '' }));
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const COLOUR_LIST = [['Black', '#111827'], ['White', '#F9FAFB'], ['Grey', '#6B7280'], ['Matt Grey', '#4B5563'], ['Silver', '#C0C4CC'], ['Red', '#DC2626'], ['Maroon', '#7F1D1D'], ['Orange', '#EA580C'], ['Yellow', '#FACC15'], ['Green', '#16A34A'], ['Blue', '#2563EB'], ['Navy Blue', '#1E3A8A'], ['Brown', '#78350F'], ['Gold', '#CA8A04']];

const styles = StyleSheet.create({
  colourChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  colourDot: { width: 14, height: 14, borderRadius: 7, borderWidth: 1, borderColor: 'rgba(0,0,0,0.15)' },
  colourText: { fontSize: 12.5, color: colors.textSecondary },
  screen: { flex: 1, backgroundColor: colors.bgCard },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  back: { width: 32, height: 32, justifyContent: 'center' },
  title: { fontSize: 17, fontWeight: '700', color: colors.textPrimary, flex: 1 },
  content: { padding: spacing.lg, paddingBottom: 32 },
  alert: { backgroundColor: colors.dangerLight, color: colors.danger, padding: 10, borderRadius: radii.sm, marginBottom: spacing.md, fontSize: 13 },
  group: { fontSize: 12, fontWeight: '800', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: spacing.md, marginBottom: spacing.sm },
  field: { marginBottom: spacing.md },
  label: { ...typography.label, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.input, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14, color: colors.textPrimary, backgroundColor: colors.bgCard, outlineStyle: 'none' },
  inputError: { borderColor: colors.danger },
  multiline: { minHeight: 84, textAlignVertical: 'top' },
  picker: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pickerText: { flex: 1, fontSize: 14, color: colors.textPrimary },
  error: { fontSize: 12, color: colors.danger, marginTop: 4 },
  help: { fontSize: 12, color: colors.textMuted, marginTop: 4 },
  footer: { padding: spacing.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.bgCard },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bgCard, borderTopLeftRadius: radii.modal, borderTopRightRadius: radii.modal, paddingBottom: spacing.xl },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  sheetTitle: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  sheetDone: { fontSize: 14, fontWeight: '700', color: colors.primary },
  sheetNote: { fontSize: 13, color: colors.textSecondary, padding: spacing.lg },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13, paddingHorizontal: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  optionText: { fontSize: 14, color: colors.textPrimary, flex: 1 },
  lookupSearch: { flexDirection: 'row', alignItems: 'center', gap: 8, margin: spacing.lg, marginBottom: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.input, paddingHorizontal: 12 },
  lookupInput: { flex: 1, paddingVertical: 10, fontSize: 14, color: colors.textPrimary, outlineStyle: 'none' },
  steps: { flexDirection: 'row', gap: 6, paddingHorizontal: spacing.lg, paddingTop: 10 },
  stepBar: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.border },
  stepOn: { backgroundColor: colors.primary },
  bookRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  bookName: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  bookDone: { fontSize: 12, color: colors.success, marginTop: 2 },
  bookInput: { width: 110, borderWidth: 1, borderColor: colors.border, borderRadius: radii.input, paddingHorizontal: 10, height: 40, fontSize: 14, color: colors.textPrimary, outlineStyle: 'none' },
  bookAdd: { paddingHorizontal: 14, height: 40, borderRadius: radii.button, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  bookAddText: { color: '#FFFFFF', fontWeight: '800' }
});
