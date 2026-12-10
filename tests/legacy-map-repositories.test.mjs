import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	parseLegacyFeatures,
	normalizeLegacyMap,
	parseLegacyData
} from '../src/lib/server/legacy-map-repositories.js';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/legacy-map.json', import.meta.url)));
const features = parseLegacyFeatures(fixture.features);
const config = normalizeLegacyMap(features, fixture.text, fixture.csv);
const over65 = JSON.parse(
	readFileSync(new URL('./fixtures/legacy-over65-map.json', import.meta.url))
);

test('loads the original over65 object literal with its URL and all 27 countries', () => {
	const features = parseLegacyFeatures(over65.features);
	const loaded = normalizeLegacyMap(features, over65.text, over65.csv);
	assert.equal(features.mapTitle, 'population-over65');
	assert.equal(features.vercelURL, 'https://map-proportion-population-over65.vercel.app/');
	assert.equal(features.percentRounded, false);
	assert.equal(loaded.title, over65.text.heading);
	assert.equal(loaded.colourScheme, 'blue');
	assert.equal(loaded.data, over65.csv);
	assert.equal(loaded.parsedData.length, 27);
	assert.equal(loaded.parsedData.find((row) => row.id === 'DE').value, 0.352);
});

test('preserves comment markers, escaped quotes and trailing commas in legacy literals', () => {
	const parsed = parseLegacyFeatures(String.raw`export const config = {
		/* old map settings */
		datasetType: 'binary',
		colourScheme: 'green-blue',
		vercelURL: 'https://example.com/map//path', // deployment URL
		title: 'Europe\'s "older" maps /* literal text */',
	};`);
	assert.equal(parsed.vercelURL, 'https://example.com/map//path');
	assert.equal(parsed.title, 'Europe\'s "older" maps /* literal text */');
	assert.equal(parsed.datasetType, 'binary');
});

test('rejects executable expressions, extra statements and incompatible settings', () => {
	for (const expression of [
		"{ datasetType: 'values', colourScheme: process.exit() }",
		"{ datasetType: 'values', colourScheme: (() => 'blue')() }",
		"{ datasetType: 'values', get colourScheme() { return 'blue'; } }",
		"{ datasetType: 'values', colourScheme: 'blue' }; process.exit()",
		"{ datasetType: 'other', colourScheme: 'blue' }",
		"{ datasetType: 'values' }",
		'null',
		'[]'
	]) {
		assert.throws(() => parseLegacyFeatures(`export const config = ${expression};`));
	}
});

test('loads the split configuration, texts and all 27 farmer-age CSV records', () => {
	assert.equal(config.title, fixture.text.heading);
	assert.equal(config.colourScheme, 'green-blue');
	assert.equal(config.parsedData.length, 27);
	assert.equal(config.parsedData.find((x) => x.id === 'AT').value, 0.241);
	assert.equal(config.parsedData.find((x) => x.id === 'AT').extraInfo, false);
	assert.equal(config.data, fixture.csv);
	assert.equal(config.customUnitLabel, fixture.text.tooltip1);
	assert.equal(config.percentRounded, true);
});

test('preserves quoted CSV text, nulls, zero and multimedia fields', () => {
	const rows = parseLegacyData(
		'country,id,value,extraInfo,text_content,video_url\nGermany,DE,0,TRUE,"Text, with comma",https://video.example\nFrance,FR,null,FALSE,"Line one\nLine two",'
	);
	assert.equal(rows[0].value, 0);
	assert.equal(rows[0].extraInfo, true);
	assert.equal(rows[0].text_content, 'Text, with comma');
	assert.equal(rows[0].video_url, 'https://video.example');
	assert.equal(rows[1].value, null);
	assert.equal(rows[1].text_content, 'Line one\nLine two');
});
