use std::collections::VecDeque;
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricSample {
    pub timestamp: DateTime<Utc>,
    pub bytes_per_sec: f64,
    pub files_per_sec: f64,
    pub latency_ms: Option<f64>,
    pub active_transfers: usize,
}

#[derive(Debug)]
pub struct MetricsCollector {
    capacity: usize,
    samples: Mutex<VecDeque<MetricSample>>,
}

impl Default for MetricsCollector {
    fn default() -> Self {
        Self::new(60)
    }
}

impl MetricsCollector {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            samples: Mutex::new(VecDeque::with_capacity(capacity)),
        }
    }

    pub fn push(&self, sample: MetricSample) {
        let mut guard = self.samples.lock().unwrap();
        if guard.len() >= self.capacity {
            guard.pop_front();
        }
        guard.push_back(sample);
    }

    pub fn snapshot(&self) -> Vec<MetricSample> {
        self.samples.lock().unwrap().iter().cloned().collect()
    }
}
